// The boundary is a reliable, ordered RTCDataChannel, not individual packets.
export function network({timer, now}, latency) {
  const pcs = [];
  class Channel {
    constructor(label) { Object.assign(this, {label, ordered: true, maxRetransmits: null, maxPacketLifeTime: null, readyState: 'connecting', busy: 0}); }
    sent = [];
    send(data) {
      this.sent.push(data);
      if (this.readyState !== 'open') throw new Error('InvalidStateError');
      this.busy = Math.max(this.busy, now() + latency(data));
      timer(() => { if (this.other.readyState === 'open') this.other.onmessage?.({data}); }, this.busy - now());
    }
  }
  class Connection {
    sctp = {state: 'connected'}; iceGatheringState = 'complete'; signalingState = 'stable';
    constructor() { this.id = pcs.push(this) - 1; }
    createDataChannel(label) { return this.channel = new Channel(label); }
    async setLocalDescription() { this.localDescription = {sdp: `v=0\r\nm=application ${this.id}\r\na=candidate:1 typ host`}; }
    retries = [];
    async addIceCandidate({candidate}) {
      this.retries.push(candidate);
      this.remoteDescription.sdp += `\r\na=${candidate}`;
    }
    async setRemoteDescription({type, sdp}) {
      this.remoteDescription = {type, sdp};
      const other = pcs[Number(/m=application (\d+)/.exec(sdp)[1])];
      this.remote = other; other.remote = this;
      if (type !== 'answer') return;
      const a = this.channel, b = other.channel = new Channel(a.label);
      a.other = b; b.other = a;
      timer(() => { other.ondatachannel({channel: b}); a.readyState = b.readyState = 'open'; a.onopen(); b.onopen(); }, 50);
    }
    async getStats() { return new Map([['t', {type: 'transport', selectedCandidatePairId: 'p'}], ['p', {localCandidateId: 'c', remoteCandidateId: 'c'}], ['c', {candidateType: 'host'}]]); }
    close() {
      this.signalingState = 'closed';
      if (!this.channel) return;
      this.channel.readyState = 'closed';
      const other = this.channel.other;
      if (other) timer(() => { if (other.readyState !== 'closed') { other.readyState = 'closed'; other.onclose?.(); } }, 40);
    }
  }
  return {pcs, Connection};
}
