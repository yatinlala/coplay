// The real content.ts, Peer and engine on both sides, over a fake
// RTCPeerConnection with simulated time and latency. Only the adapter is fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { generator } from './fuzz.js';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('/peacock-player')) {
      return {url: 'data:text/javascript,' + encodeURIComponent('export const peacockPlayer = (...a) => globalThis.fakePlayer(...a); export const peacockReady = () => globalThis.fakeReady(); export const contentId = () => globalThis.fakeContent(); export const trace = []; export const unexplainedPause = () => globalThis.fakeUnexplained()'), shortCircuit: true};
    }
    if (specifier.startsWith('.') && context.parentURL?.includes('/src/') && !/\.ts$/.test(specifier)) specifier += '.ts';
    return next(specifier, context);
  },
});
const src = process.env.SRC ?? '../src';
const breathe = () => new Promise(setImmediate);
const real = {setTimeout, clearTimeout, setInterval, clearInterval, now: performance.now.bind(performance)};
let now = 0, ids = 0, queue = new Map(), latency = () => 40;
let errors = [];
const timer = (fn, ms, every) => { const id = ++ids; queue.set(id, {at: now + Math.max(0, ms || 0), fn, every}); return id; };
globalThis.window = globalThis;
globalThis.addEventListener = () => {};
globalThis.document = {querySelector: () => null, querySelectorAll: () => [], addEventListener() {},
  createElement: () => ({style: {}, dataset: {}, setAttribute() {}, attachShadow: () => ({appendChild: child => child}), remove() {}}), documentElement: {append() {}}};
globalThis.location = {pathname: '/movie', hostname: 'x', href: 'x'};

async function advance(ms) {
  const end = now + ms;
  for (;;) {
    let key, task;
    for (const [k, t] of queue) if (t.at <= end && (!task || t.at < task.at)) { key = k; task = t; }
    if (!task) break;
    now = task.at;
    if (task.every) task.at += task.every; else queue.delete(key);
    try { task.fn(); } catch (e) { errors.push(e); }
    await breathe();
  }
  now = end;
}

const pcs = [];
class Channel {
  constructor(label) { Object.assign(this, {label, ordered: true, maxRetransmits: null, maxPacketLifeTime: null, readyState: 'connecting', busy: 0}); }
  send(data) {
    if (this.readyState !== 'open') throw new Error('InvalidStateError');
    this.busy = Math.max(this.busy, now + latency(data));
    timer(() => { if (this.other.readyState === 'open') this.other.onmessage?.({data}); }, this.busy - now);
  }
}
globalThis.RTCPeerConnection = class {
  sctp = {state: 'connected'}; iceGatheringState = 'complete'; signalingState = 'stable';
  constructor() { this.id = pcs.push(this) - 1; }
  createDataChannel(label) { return this.channel = new Channel(label); }
  async setLocalDescription() { this.localDescription = {sdp: `v=0\r\nm=application ${this.id}\r\na=candidate:1 typ host`}; }
  async setRemoteDescription({type, sdp}) {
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

let loads = 0;
export async function wiring({ready = () => 200} = {}) {
  queue = new Map(); errors = []; now = 1000; latency = () => 40;
  Object.assign(globalThis, {setTimeout: (f, ms) => timer(f, ms), clearTimeout: id => queue.delete(id),
    setInterval: (f, ms) => timer(f, ms, ms), clearInterval: id => queue.delete(id)});
  performance.now = () => now;
  async function side(name) {
    let handler;
    globalThis.chrome = {runtime: {getManifest: () => ({version: '1.0'}), onMessage: {addListener: fn => { handler = fn; }}}};
    await import(`${src}/content.ts?${++loads}`);
    const self = {name, video: {position: 20, since: 0, playing: false, phase: 'content', seeking: false}, open: 0, limit: Infinity, controlled: 0};
    const v = self.video;
    const read = () => ({contentId: self.content ?? '/movie', phase: v.phase, playing: v.playing, ready: !v.seeking,
      position: v.position + (v.playing && !v.seeking && v.phase === 'content' ? (v.rate ?? 1) * (now - v.since) / 1000 : 0)});
    const freeze = () => { v.position = read().position; v.since = now; };
    let listener;
    self.read = read;
    self.make = async () => {
      self.open++;
      await new Promise(done => timer(done, ready(name)));
      if (self.autoplay) { freeze(); v.playing = true; self.autoplay = false; } // a new player
      const go = to => { self.controlled++; if (to > self.limit) throw new Error('Invalid Peacock content position'); freeze(); v.position = to; v.seeking = true; timer(() => { freeze(); v.seeking = false; }, 100); };
      const pause = () => { self.controlled++; freeze(); v.playing = false; };
      return {read, onIntent: fn => { listener = fn; return () => { listener = undefined; }; }, pause, seek: go,
        adjust: s => { self.controlled++; freeze(); v.rate = s > 0 ? 1.08 : 0.92; const key = v.key = {}; timer(() => { if (v.key === key) { freeze(); v.rate = 1; } }, Math.abs(s) / 0.08 * 1000); },
        cue: to => { pause(); go(to); }, play: async () => { self.controlled++; freeze(); v.playing = true; }, close: () => { self.open--; }};
    };
    self.user = (action, position) => { freeze(); if (action !== 'seek') v.playing = action === 'play'; else v.position = position; listener?.({action, position}); };
    self.send = async request => {
      globalThis.fakePlayer = self.make; // startSync calls it synchronously
      const result = new Promise(done => handler(request, {}, done));
      return result;
    };
    self.status = () => self.send({action: 'inspect'});
    return self;
  }
  // Several players exist, so find whose content script is asking.
  const host = await side('host'), guest = await side('guest');
  let turn = 0;
  const pick = () => { const stack = new Error().stack; return Number(/content\.ts\?(\d+)/.exec(stack)?.[1]) === loads ? guest : host; };
  const makers = new Map([[host, host.make], [guest, guest.make]]);
  for (const s of [host, guest]) s.make = () => makers.get(pick())();
  globalThis.fakePlayer = host.make;
  host.element = {}; guest.element = {};
  document.querySelector = selector => selector.startsWith('video') ? pick().element ?? null : null;
  globalThis.fakeReady = () => !pick().away;
  globalThis.fakeUnexplained = () => pick().unexplained ?? -Infinity;
  globalThis.fakeContent = () => pick().content ?? '/movie';
  const offer = async (s, request, phase) => {
    await s.send(request);
    for (let i = 0; i < 1000; i++) { const st = await s.status(); if (st.phase === phase) return st.code; await new Promise(r => real.setTimeout(r, 1)); }
    throw new Error('no code');
  };
  const code = await offer(host, {action: 'create', localOnly: true, text: ''}, 'offer');
  const answer = await offer(guest, {action: 'join', localOnly: true, text: code}, 'answer');
  const ok = await host.send({action: 'accept', text: answer});
  assert.ok(!ok.failure, ok.failure);
  return {host, guest, errors: () => errors, advance,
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
      if (r() < 0.45) void p.send({action: 'sync'});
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
    assert.deepEqual(w.errors(), []);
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
    const back = now + seconds * 1000;
    setLatency(() => Math.max(40, back - now)); // reliable: late, not lost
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
