// The real session, Peer and engine on both sides, over a fake
// RTCPeerConnection with simulated time and latency. Only the adapter is fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createParty } from '../src/extension/session.ts';
import { generator } from './fuzz.js';
import { scheduler } from './clock.js';

const realTimeout = setTimeout;
let timer, now, latency;
globalThis.window = globalThis;
globalThis.chrome = {runtime: {getManifest: () => ({version: '1.0'})}};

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
globalThis.RTCPeerConnection = class {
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
};

export async function wiring({ready = () => 200} = {}) {
  const clock = scheduler(1000, () => new Promise(setImmediate));
  const {advance, cancel} = clock;
  timer = clock.timer;
  now = clock.now;
  latency = () => 40;
  pcs.length = 0;
  Object.assign(globalThis, {setTimeout: timer, clearTimeout: cancel,
    setInterval: (f, ms) => timer(f, ms, ms), clearInterval: cancel});
  performance.now = now;
  function side(name) {
    const self = {name, video: {position: 20, since: 0, playing: false, phase: 'content', seeking: false}, open: 0, limit: Infinity, controlled: 0};
    const v = self.video;
    const read = () => ({contentId: self.content ?? '/movie', phase: v.phase, playing: v.playing, ready: !v.seeking,
      position: v.position + (v.playing && !v.seeking && v.phase === 'content' ? (v.rate ?? 1) * (now() - v.since) / 1000 : 0)});
    const freeze = () => { v.position = read().position; v.since = now(); };
    let listener;
    self.read = read;
    async function attach(signal) {
      self.open++;
      await new Promise(done => timer(done, ready(name)));
      if (signal.aborted) { self.open--; signal.throwIfAborted(); }
      if (self.autoplay) { freeze(); v.playing = true; self.autoplay = false; } // a new player
      const go = to => { self.controlled++; if (to > self.limit) throw new Error('Invalid Peacock content position'); freeze(); v.position = to; v.seeking = true; timer(() => { freeze(); v.seeking = false; }, 100); };
      const pause = () => { self.controlled++; freeze(); v.playing = false; };
      const close = () => { listener = undefined; self.open--; };
      return {read, onIntent: fn => { listener = fn; return close; }, pause, seek: go,
        adjust: s => { self.controlled++; freeze(); v.rate = s > 0 ? 1.08 : 0.92; const key = v.key = {}; timer(() => { if (v.key === key) { freeze(); v.rate = 1; } }, Math.abs(s) / 0.08 * 1000); },
        cue: to => { pause(); go(to); }, play: async () => { self.controlled++; freeze(); v.playing = true; }, close};
    }
    self.user = (action, position) => { freeze(); if (action !== 'seek') v.playing = action === 'play'; else v.position = position; listener?.({action, position}); };
    self.element = {};
    const party = createParty({
      attach, video: () => self.element, contentId: () => read().contentId,
      ready: () => !self.away, unexplainedPause: () => self.unexplained ?? -Infinity, trace: [],
    });
    self.send = party.handle;
    self.status = () => self.send({action: 'inspect'});
    return self;
  }
  const host = side('host'), guest = side('guest');
  const offer = async (s, request, phase) => {
    await s.send(request);
    for (let i = 0; i < 1000; i++) { const st = await s.status(); if (st.phase === phase) return st.code; await new Promise(r => realTimeout(r, 1)); }
    throw new Error('no code');
  };
  async function pair() {
    const code = await offer(host, {action: 'create', localOnly: true, text: ''}, 'offer');
    const answer = await offer(guest, {action: 'join', localOnly: true, text: code}, 'answer');
    await host.send({action: 'accept', text: answer});
  }
  await pair();
  return {host, guest, pair, advance,
    async modes() { const [a, b] = [await host.status(), await guest.status()]; return `${a.sync}/${b.sync} ${a.syncError}|${b.syncError} ${a.phase}/${b.phase}`; }};
}
export const setLatency = fn => { latency = fn; };
const synced = /^(playing\/playing|paused\/paused) \| /;

test('pairs, synchronizes and controls', async () => {
  const w = await wiring();
  await w.advance(3000);
  assert.match(await w.modes(), synced);
  w.guest.user('play');
  await w.advance(3000);
  assert.match(await w.modes(), /^playing\/playing/);
});

test('resync on a slow link: messages of the previous run are ignored', async () => {
  for (const who of ['host', 'guest']) for (const ms of [40, 300, 600]) {
    const w = await wiring();
    setLatency(() => ms);
    await w.advance(8000);
    for (let i = 0; i < 3; i++) { w.guest.user('play'); await w.advance(2 * ms + 100); w.host.user('pause'); await w.advance(3000); }
    w.guest.user('play'); w.host.user('seek', 80);
    await w.advance(50);
    await w[who].send({action: 'sync'});
    await w.advance(9000);
    assert.match(await w.modes(), synced, `${who} ${ms}`);
    w.guest.user('play');
    await w.advance(5000);
    assert.match(await w.modes(), /^playing\/playing/, `${who} ${ms}`);
  }
});

test('both press resync at once', async () => {
  for (const gap of [0, 100, 500, 900]) {
    const w = await wiring();
    setLatency(() => 400);
    await w.advance(8000);
    void w.host.send({action: 'sync'});
    await w.advance(gap);
    void w.guest.send({action: 'sync'});
    await w.advance(9000);
    assert.match(await w.modes(), synced, `gap ${gap}`);
  }
});

test('a guest control before the host is ready is not lost', async () => {
  const w = await wiring({ready: name => name === 'host' ? 2000 : 100});
  await w.advance(1200);
  w.guest.user('play');
  await w.advance(9000);
  assert.match(await w.modes(), /^playing\/playing/);
});

test('an unreachable position stops visibly instead of wedging', async () => {
  for (const playing of [true, false]) {
    const w = await wiring();
    await w.advance(4000);
    if (playing) { w.host.user('play'); await w.advance(3000); }
    w.guest.limit = 100;
    w.host.user('seek', 101);
    await w.advance(1000);
    assert.match(await w.modes(), /^stopped\/stopped/);
    assert.equal(w.host.video.playing || w.guest.video.playing, false);
  }
});

test('the adapter is released when synchronization ends', async () => {
  for (const end of ['disconnect', 'peer']) {
    const w = await wiring();
    await w.advance(4000);
    await (end === 'peer' ? w.host : w.guest).send({action: 'disconnect'});
    await w.advance(1000);
    assert.equal(w.guest.open, 0, end);
    assert.equal(w.host.open, 0, end);
  }
});

test('Resync from either side carries on playing or stays paused', async () => {
  for (const side of ['host', 'guest']) for (const playing of [true, false]) {
    const w = await wiring();
    await w.advance(4000);
    if (playing) { w.host.user('play'); await w.advance(3000); }
    void w[side].send({action: 'sync'});
    await w.advance(9000);
    assert.match(await w.modes(), playing ? /^playing\/playing/ : /^paused\/paused/, `${side} ${playing}`);
  }
});

test('random resyncs always end synchronized or restartable', async () => {
  for (let seed = 0; seed < Number(process.env.SEEDS ?? 60); seed++) {
    const r = generator(seed);
    const w = await wiring({ready: () => 100 + r(1500)});
    const base = r(600);
    setLatency(() => base + r(100));
    await w.advance(r(6000));
    for (let i = 0; i < 12; i++) {
      const p = r() < 0.5 ? w.host : w.guest;
      if (r() < 0.45) {
        if ((await p.status()).phase === 'connected') await p.send({action: 'sync'});
      }
      else p.user(['play', 'pause', 'seek'][Math.floor(r(3))], r(400));
      await w.advance(r(2500));
    }
    await w.advance(20000);
    assert.match(await w.modes(), synced, `seed ${seed}`);
    assert.ok(Math.abs(w.host.read().position - w.guest.read().position) < 0.25, `seed ${seed}`);
  }
});

test('starts again by itself when a video returns or both open the next episode', async () => {
  for (const name of ['host', 'guest']) {
    const w = await wiring();
    await w.advance(3000);
    w.guest.user('play');
    await w.advance(3000);
    const self = w[name], other = w[name === 'host' ? 'guest' : 'host'];
    self.away = true;
    self.element = undefined;
    self.content = '/watch/error';
    await w.advance(8000);
    assert.match(await w.modes(), /^stopped\/stopped/);
    self.content = undefined;
    self.element = {};
    self.away = false;
    await w.advance(6000);
    assert.match(await w.modes(), /^playing\/playing/);
    // Peacock's error screen keeps the address. Dismissing it opens a new player.
    self.video.phase = 'unknown';
    self.element = undefined;
    self.away = true;
    await w.advance(5000);
    assert.equal((await self.status()).lost, true);
    self.video.phase = 'content';
    self.element = {};
    self.away = false;
    await w.advance(6000);
    assert.match(await w.modes(), /^playing\/playing/);
    self.content = '/next';
    await w.advance(10000);
    assert.match(await w.modes(), /^stopped\/stopped/);
    other.content = '/next';
    await w.advance(8000);
    assert.match(await w.modes(), /^playing\/playing/);
  }
});

test('a pause caused by the error page does not leave both paused afterwards', async () => {
  for (const name of ['host', 'guest']) for (const person of [false, true]) {
    const w = await wiring();
    await w.advance(3000);
    w.guest.user('play');
    await w.advance(3000);
    const self = w[name];
    self.user('pause');
    if (!person) self.unexplained = performance.now();
    await w.advance(1200);
    self.element = undefined;
    self.away = true;
    self.video.phase = 'unknown';
    await w.advance(30000);
    self.element = {};
    self.away = false;
    self.video.phase = 'content';
    await w.advance(9000);
    assert.match(await w.modes(), person ? /^paused\/paused/ : /^playing\/playing/, `${name} ${person}`);
  }
});

test('a paused party stays paused when Peacock brings a new player that starts by itself', async () => {
  for (const name of ['host', 'guest']) for (const next of [false, true]) {
    const w = await wiring();
    await w.advance(3000);
    w.guest.user('play');
    await w.advance(3000);
    w.host.user('pause');
    await w.advance(10000);
    const self = w[name], other = w[name === 'host' ? 'guest' : 'host'];
    self.element = undefined;
    self.away = true;
    self.video.phase = 'unknown';
    await w.advance(16000);
    self.element = {};
    self.away = false;
    self.video.phase = 'content';
    self.autoplay = true;
    if (next) { self.content = other.content = '/next'; other.autoplay = true; }
    await w.advance(12000);
    // Another episode was opened to be watched, though.
    assert.match(await w.modes(), next ? /^playing\/playing/ : /^paused\/paused/, `${name} ${next}`);
  }
});

test('says which side went to sleep', async () => {
  for (const name of ['host', 'guest']) {
    const w = await wiring();
    await w.advance(5000);
    const pc = pcs.at(name === 'host' ? -2 : -1), other = pc.channel.other;
    // Chrome itself closes connections when the computer sleeps.
    pc.signalingState = pc.channel.readyState = other.readyState = 'closed';
    pc.channel.onclose(); other.onclose();
    await w.advance(1000);
    const own = await w[name].status(), their = await w[name === 'host' ? 'guest' : 'host'].status();
    assert.match(own.error, /this computer/i);
    assert.match(their.error, /other side/);
    assert.match(await w.modes(), /closed\/closed$/);
  }
});

test('a connection that comes back starts a stopped party again', async () => {
  for (const seconds of [10, 40, 90, 300]) for (const action of ['none', 'pause', 'seek']) {
    const w = await wiring();
    await w.advance(3000);
    w.guest.user('play');
    await w.advance(3000);
    const back = now() + seconds * 1000;
    setLatency(() => Math.max(40, back - now())); // reliable: late, not lost
    if (action !== 'none') w.guest.user(action, 300);
    await w.advance(seconds * 1000 - 100);
    assert.equal((await w.host.status()).away, true);
    assert.equal((await w.host.status()).phase, 'connected');
    await w.advance(12000);
    assert.equal((await w.host.status()).away, false);
    assert.match(await w.modes(), synced, `${seconds} ${action}`);
    if (action !== 'seek' || seconds < 50) assert.match(await w.modes(), action === 'pause' ? /^paused/ : /^playing/, `${seconds} ${action}`);
    assert.ok(Math.abs(w.host.read().position - w.guest.read().position) < 0.3, `${seconds} ${action}`);
  }
});

test('re-pair during calibration cannot strand the new session', async () => {
  const w = await wiring({ready: name => name === 'host' ? 5000 : 200});
  await w.advance(1100);
  assert.equal((await w.host.status()).sync, 'starting');
  await w.host.send({action: 'disconnect'});
  await w.advance(200);
  await w.pair();
  await w.advance(12000);
  assert.match(await w.modes(), synced);
  assert.equal(w.host.open, 1);
});

test('each retry uses only the original ICE candidates', async () => {
  const w = await wiring();
  await w.advance(3000);
  setLatency(() => 60000);
  await w.advance(16000);
  for (const pc of pcs.slice(-2)) {
    assert.ok(pc.retries.length >= 3);
    assert.ok(pc.retries.length <= 6, `unexpected ${pc.retries.length} retries`);
  }
});

test('an early greeting cannot make us send a heartbeat before our own greeting', async () => {
  const w = await wiring();
  const {sctp} = pcs[1];
  sctp.state = 'connecting';
  await w.advance(250);
  sctp.state = 'connected';
  sctp.onstatechange();
  await w.advance(5000);
  assert.match(await w.modes(), synced);
});

test('the guest waits for proof its greeting arrived before sending a heartbeat', async () => {
  const w = await wiring();
  await w.advance(3000);
  assert.match(await w.modes(), synced);
  const [host, guest] = pcs.map(pc => pc.channel.sent);
  assert.match(host[0], /^hello:/);
  assert.match(guest[0], /^hello:/);
  assert.equal(host[1], 'ping');
  assert.equal(guest[1], 'pong');
});
