import type { Transport } from '../sync/contracts.ts';
import { decode, encode, lifetime, type Bundle } from './bundle.ts';
import { note } from '../diagnostics/report.ts';

// The period of silence after which the link counts as interrupted, and the maximum
// time to attempt reconnection.
const quiet = 7000;
const patience = 10 * 60_000;

async function selectedPath(pc: RTCPeerConnection, allowRelay: boolean) {
  const stats = await pc.getStats();
  const transport = [...stats.values()].find(s => s.type === 'transport' && s.selectedCandidatePairId);
  const pair = stats.get(transport?.selectedCandidatePairId);
  const local = stats.get(pair?.localCandidateId)?.candidateType;
  const remote = stats.get(pair?.remoteCandidateId)?.candidateType;
  if (!local || !remote) return; // No pair is selected, for example during an outage.
  if (![local, remote].every(type => ['host', 'srflx', 'prflx'].includes(type) || (allowRelay && type === 'relay'))) {
    throw new Error('Cannot verify the selected network path');
  }
  return `${local} → ${remote}`;
}

// An empty relay option permits the other participant's TURN candidate. Server
// settings and credentials are never imported from a pairing code.
export type Relay = {server?: RTCIceServer};

export class Peer {
  private pc: RTCPeerConnection;
  private servers: RTCIceServer[];
  private allowRelay: boolean;
  private channel?: RTCDataChannel;
  private session: string = crypto.randomUUID();
  private secret = crypto.randomUUID();
  private remoteSecret?: string;
  private finishGathering?: () => void;
  private deadline = 0;
  private heartbeat = 0;
  private heard = 0;
  private away = false;
  private revived = 0;
  private originalSdp = '';
  private sent = 0;
  private run = 0; // Counts restarts, so that messages from an earlier engine are discarded.
  private verified = false;
  private phase: 'gathering' | 'offer' | 'answer' | 'connecting' | 'connected' | 'closed' = 'gathering';
  private code = '';
  private path = '';
  private rtt?: number;
  private error = '';
  private receive?: (text: string) => void;
  private lost?: () => void;
  // Called when the connection is established or the other side requests a resync.
  onsync?: () => void;
  // Called when messages arrive again after an interruption. Messages are delayed by
  // an interruption but never lost.
  onreturn?: () => void;
  onclose?: () => void;

  constructor(localOnly: boolean, relay?: Relay) {
    if (localOnly && relay) throw new Error('Local testing cannot use TURN');
    this.allowRelay = !!relay;
    this.servers = localOnly ? [] : [{urls: 'stun:stun.l.google.com:19302'}];
    if (relay?.server) this.servers.push(relay.server);
    this.pc = this.open();
  }

  private noPath() {
    return this.allowRelay ? 'No connection. Check TURN credentials and firewall.' : 'No direct path. Check NAT or firewall.';
  }

  private open() {
    const pc = new RTCPeerConnection({iceServers: this.servers});
    pc.onconnectionstatechange = () => {
      note(`link ${pc.connectionState}`);
      // After the connection is established, a failure indicates an outage. See
      // revive().
      if (pc.connectionState === 'failed' && this.phase !== 'connected') this.close(this.noPath());
    };
    pc.ondatachannel = event => this.attach(event.channel, true);
    return pc;
  }

  status() {
    return {phase: this.phase, code: this.code, path: this.path, relayed: this.path.includes('relay'), rtt: this.rtt, away: this.away, error: this.error};
  }

  // Engine messages share the channel with the handshake and the heartbeat.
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
    note(`closed ${reason}`);
    this.away = false;
    this.code = '';
    this.error = reason;
    clearTimeout(this.deadline);
    clearInterval(this.heartbeat);
    this.pc.close();
    this.finishGathering?.();
    this.lost?.();
    this.onclose?.();
  }

  async start(invite?: Bundle, tries = 0): Promise<void> {
    const role = invite ? 'answer' : 'offer';
    if (!tries) this.timeout(15000, 'ICE address gathering timed out');
    if (invite) {
      this.session = invite.session;
      this.remoteSecret = invite.secret;
      // The message of the browser quotes the invalid line, which can contain an address.
      await this.pc.setRemoteDescription(invite).catch(() => { throw new Error('Invalid invitation description'); });
      this.originalSdp = invite.sdp;
    } else {
      this.attach(this.pc.createDataChannel('coplay-v1'), false);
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
    if (!sdp?.includes('a=candidate:')) {
      // A busy browser sometimes finds no address on the first attempt.
      if (tries === 10) throw new Error('Chrome found no network address. Check the connection and start over.');
      note('no address yet');
      if (this.channel) this.channel.onclose = this.channel.onerror = null;
      this.channel = undefined;
      pc.onconnectionstatechange = null;
      pc.close();
      await new Promise(resolve => setTimeout(resolve, 500));
      if (this.phase === 'closed') return;
      this.pc = this.open();
      return this.start(invite, tries + 1);
    }
    const code = await encode({session: this.session, secret: this.secret, created: Date.now(), version: chrome.runtime.getManifest().version, type: role, sdp});
    if (this.phase === 'closed') return;
    this.code = code;
    this.phase = role;
    this.timeout(lifetime, 'Pairing timed out');
  }

  async accept(text: string) {
    const answer = await decode(text, 'answer', this.allowRelay);
    if (answer.session !== this.session) throw new Error('Answer belongs to another invitation');
    if (this.phase !== 'offer') throw new Error('Not waiting for an answer');
    this.phase = 'connecting';
    this.code = '';
    this.remoteSecret = answer.secret;
    this.timeout(30000, this.noPath());
    try {
      await this.pc.setRemoteDescription(answer);
      this.originalSdp = answer.sdp;
    } catch {
      this.close('Invalid answer description');
    }
  }

  private attach(channel: RTCDataChannel, guest: boolean) {
    if (this.channel || channel.label !== 'coplay-v1' || !channel.ordered ||
        channel.maxRetransmits !== null || channel.maxPacketLifeTime !== null) {
      this.close('Unexpected data channel');
      return;
    }
    this.channel = channel;
    const pc = this.pc;
    const gone = () => {
      // Chrome closes every connection when the computer enters sleep.
      this.close(pc.signalingState === 'closed' ? 'This computer went to sleep, which ended the connection. Pair again.'
        : 'The other side left or lost the connection');
    };
    channel.onclose = gone;
    channel.onerror = event => {
      note(`channel: ${(event as RTCErrorEvent).error?.message}`);
      gone();
    };
    // Chrome can deliver a ping before the first hello even on an ordered channel.
    // The handshake therefore alternates: host hello, guest hello, host ping, guest
    // pong. Neither side sends a second message until it receives a reply to its
    // first.
    const startHeartbeat = () => {
      this.heartbeat = window.setInterval(() => this.ping(), 2000);
      void this.ping();
    };
    let ready = false;
    const greet = () => {
      if (ready && (!guest || this.verified)) channel.send(`hello:${this.session}:${this.remoteSecret}`);
    };
    channel.onopen = () => {
      if (this.phase === 'closed') return;
      this.timeout(15000, 'Handshake timed out');
      // The guest's channel can open before SCTP is ready to send.
      const sctp = this.pc.sctp!;
      const check = () => {
        if (sctp.state !== 'connected' || channel.readyState !== 'open') return;
        sctp.onstatechange = null;
        ready = true;
        greet();
      };
      sctp.onstatechange = check;
      check();
    };
    channel.onmessage = ({data}) => {
      if (this.phase === 'closed') return;
      this.heard = performance.now();
      if (!this.verified) {
        if (data !== `hello:${this.session}:${this.secret}`) return this.close('Wrong session or pairing secret');
        this.verified = true;
        if (guest) greet();
        else startHeartbeat();
      } else if (data === 'ping') {
        channel.send('pong');
        if (!this.heartbeat) startHeartbeat();
      } else if (data === 'pong' && this.sent) {
        // The round trip of a ping sent during an outage does not measure the
        // connection.
        if (!this.away) this.rtt = Math.round(this.heard - this.sent);
        this.sent = 0;
        if (this.phase !== 'connected') {
          this.phase = 'connected';
          this.code = '';
          clearTimeout(this.deadline);
          note('connected');
          this.onsync?.();
        } else if (this.away) {
          this.away = false;
          note('link back');
          this.onreturn?.();
        }
      } else if (typeof data === 'string' && /^sync:\d{1,9}$/.test(data)) {
        const run = Number(data.slice(5));
        if (run <= this.run) return; // Both sides requested a resync at the same time.
        this.run = run;
        this.lost?.();
        if (this.phase === 'connected') this.onsync?.();
      } else if (typeof data === 'string' && /^\d{1,9}\{/.test(data)) {
        const start = data.indexOf('{');
        if (Number(data.slice(0, start)) === this.run) this.receive?.(data.slice(start)); // Without a running engine, the message is discarded.
      } else this.close('Unexpected peer message');
    };
  }

  private async ping() {
    const silent = performance.now() - this.heard;
    if (silent > (this.phase === 'connected' ? patience : 15000)) return this.close('The connection was lost and could not be restored');
    if (this.phase === 'connected' && silent > quiet) {
      if (!this.away) note('link silent');
      this.away = true;
      this.revive();
    }
    try {
      const path = await selectedPath(this.pc, this.allowRelay);
      if (this.phase === 'closed') return;
      if (path && path !== this.path) note(`path ${path}`);
      this.path = path ?? this.path;
      if (!this.sent && this.path) {
        this.sent = performance.now();
        this.channel!.send('ping');
      }
    } catch (error) {
      this.close((error as Error).message);
    }
  }

  // Chrome removes a remote candidate after about 20 s of silence and ignores an
  // identical candidate that is added again. It accepts a slightly modified
  // candidate on the same encrypted connection, so no new pairing codes are
  // required. See tests/network.
  private revive() {
    const change = ++this.revived;
    // remoteDescription also includes candidates that were added by previous
    // retries.
    const sdp = this.originalSdp;
    const usernameFragment = /^a=ice-ufrag:(\S+)/m.exec(sdp)?.[1];
    const sdpMid = /^a=mid:(\S+)/m.exec(sdp)?.[1] ?? '0';
    for (const [, line] of sdp.matchAll(/^a=candidate:(.+?)\r?$/gm)) {
      const fields = line.split(' '); // foundation component protocol priority address ...
      fields[0] = String(change);
      fields[3] = String(Math.max(1, Number(fields[3]) - change));
      this.pc.addIceCandidate({candidate: 'candidate:' + fields.join(' '), sdpMid, sdpMLineIndex: 0, usernameFragment})
        .catch(() => note('address not accepted'));
    }
  }
}
