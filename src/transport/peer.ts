import type { Transport } from '../sync/contracts.ts';
import { decode, encode, lifetime, type Bundle } from './bundle';

async function directPath(pc: RTCPeerConnection) {
  const stats = await pc.getStats();
  const transport = [...stats.values()].find(s => s.type === 'transport' && s.selectedCandidatePairId);
  const pair = stats.get(transport?.selectedCandidatePairId);
  const local = stats.get(pair?.localCandidateId)?.candidateType;
  const remote = stats.get(pair?.remoteCandidateId)?.candidateType;
  if (![local, remote].every(type => ['host', 'srflx', 'prflx'].includes(type))) {
    throw new Error('Cannot verify a direct network path');
  }
  return `${local} → ${remote}`;
}

export class Peer {
  private pc: RTCPeerConnection;
  private channel?: RTCDataChannel;
  private session: string = crypto.randomUUID();
  private secret = crypto.randomUUID();
  private remoteSecret?: string;
  private finishGathering?: () => void;
  private deadline = 0;
  private heartbeat = 0;
  private lastReply = 0;
  private sent = 0;
  private run = 0; // Counts restarts, so messages of an earlier engine are dropped.
  private verified = false;
  private phase: 'gathering' | 'offer' | 'answer' | 'connecting' | 'connected' | 'closed' = 'gathering';
  private code = '';
  private path = '';
  private rtt?: number;
  private error = '';
  private receive?: (text: string) => void;
  private lost?: () => void;
  // Connected, or the other side asked to start synchronizing again.
  onsync?: () => void;

  constructor(localOnly: boolean) {
    this.pc = new RTCPeerConnection({
      iceServers: localOnly ? [] : [{urls: 'stun:stun.l.google.com:19302'}],
    });
    this.pc.onconnectionstatechange = () => {
      if (this.pc.connectionState === 'failed') this.close('No direct path. Check NAT or firewall.');
    };
    this.pc.ondatachannel = event => this.attach(event.channel);
  }

  status() {
    return {phase: this.phase, code: this.code, path: this.path, rtt: this.rtt, error: this.error};
  }

  // Engine messages share the channel with the handshake and heartbeat.
  transport(): Transport {
    return {
      session: this.session,
      send: text => {
        if (this.phase === 'connected' && this.channel!.readyState === 'open') this.channel!.send(this.run + text);
      },
      subscribe: (receive, lost) => {
        this.receive = receive;
        this.lost = lost;
        return () => { this.receive = this.lost = undefined; };
      },
    };
  }

  requestSync() {
    if (this.phase === 'connected') this.channel!.send(`sync:${++this.run}`);
  }

  private timeout(ms: number, reason: string) {
    clearTimeout(this.deadline);
    this.deadline = window.setTimeout(() => this.close(reason), ms);
  }

  close(reason = '') {
    if (this.phase === 'closed') return;
    this.phase = 'closed';
    this.code = '';
    this.error = reason;
    clearTimeout(this.deadline);
    clearInterval(this.heartbeat);
    this.pc.close();
    this.finishGathering?.();
    this.lost?.();
  }

  async start(invite?: Bundle) {
    const role = invite ? 'answer' : 'offer';
    this.timeout(15000, 'ICE address gathering timed out');
    if (invite) {
      this.session = invite.session;
      this.remoteSecret = invite.secret;
      await this.pc.setRemoteDescription(invite);
    } else {
      this.attach(this.pc.createDataChannel('finger-v1'));
    }
    await this.pc.setLocalDescription();
    const pc = this.pc;
    if (pc.iceGatheringState !== 'complete') {
      await new Promise<void>(resolve => {
        this.finishGathering = resolve;
        pc.onicegatheringstatechange = () => {
          if (pc.iceGatheringState === 'complete') resolve();
        };
      });
      if (pc.signalingState === 'closed') return;
    }
    const sdp = pc.localDescription?.sdp;
    if (!sdp?.includes('a=candidate:')) throw new Error('No local ICE candidates');
    const code = await encode({session: this.session, secret: this.secret, created: Date.now(), type: role, sdp});
    if (this.phase === 'closed') return;
    this.code = code;
    this.phase = role;
    this.timeout(lifetime, 'Pairing timed out');
  }

  async accept(text: string) {
    const answer = await decode(text, 'answer');
    if (answer.session !== this.session) throw new Error('Answer belongs to another invitation');
    if (this.phase !== 'offer') throw new Error('Not waiting for an answer');
    this.phase = 'connecting';
    this.code = '';
    this.remoteSecret = answer.secret;
    this.timeout(30000, 'No direct path. Check NAT or firewall.');
    try {
      await this.pc.setRemoteDescription(answer);
    } catch {
      this.close('Invalid answer description');
    }
  }

  private attach(channel: RTCDataChannel) {
    if (this.channel || channel.label !== 'finger-v1' || !channel.ordered ||
        channel.maxRetransmits !== null || channel.maxPacketLifeTime !== null) {
      this.close('Unexpected data channel');
      return;
    }
    this.channel = channel;
    channel.onclose = () => this.close('The other side left or lost the connection');
    channel.onerror = () => this.close('The other side left or lost the connection');
    channel.onopen = () => {
      if (this.phase === 'closed') return;
      this.timeout(15000, 'Handshake timed out');
      channel.send(`hello:${this.session}:${this.remoteSecret}`);
    };
    channel.onmessage = ({data}) => {
      if (this.phase === 'closed') return;
      if (!this.verified) {
        if (data !== `hello:${this.session}:${this.secret}`) return this.close('Wrong session or pairing secret');
        this.verified = true;
        this.lastReply = performance.now();
        this.heartbeat = window.setInterval(() => this.ping(), 2000);
        this.ping();
      } else if (data === 'ping') {
        channel.send('pong');
      } else if (data === 'pong' && this.sent) {
        this.lastReply = performance.now();
        this.rtt = Math.round(this.lastReply - this.sent);
        this.sent = 0;
        if (this.phase !== 'connected') {
          this.phase = 'connected';
          this.code = '';
          clearTimeout(this.deadline);
          this.onsync?.();
        }
      } else if (typeof data === 'string' && /^sync:\d{1,9}$/.test(data)) {
        const run = Number(data.slice(5));
        if (run <= this.run) return; // Both asked at once.
        this.run = run;
        this.lost?.();
        if (this.phase === 'connected') this.onsync?.();
      } else if (typeof data === 'string' && /^\d{1,9}\{/.test(data)) {
        const start = data.indexOf('{');
        if (Number(data.slice(0, start)) === this.run) this.receive?.(data.slice(start)); // No engine running: drop it.
      } else this.close('Unexpected peer message');
    };
  }

  private async ping() {
    if (performance.now() - this.lastReply > 15000) return this.close('Peer stopped responding');
    try {
      const path = await directPath(this.pc);
      if (this.phase === 'closed') return;
      this.path = path;
      if (!this.sent) {
        this.sent = performance.now();
        this.channel!.send('ping');
      }
    } catch (error) {
      this.close((error as Error).message);
    }
  }
}
