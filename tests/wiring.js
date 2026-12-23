// Runs the real session, Peer and engine on both sides with a fake RTCPeerConnection
// and simulated time and latency. Only the adapter is also fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createParty } from '../src/extension/session.ts';
import { generator } from './sim/random.js';
import { network } from './sim/network.js';
import { scheduler } from './clock.js';

const realTimeout = setTimeout;
let pcs, now, latency;
globalThis.window = globalThis;
globalThis.chrome = {runtime: {getManifest: () => ({version: '1.0'})}};

export async function wiring({ready = () => 200} = {}) {
  const clock = scheduler(1000, () => new Promise(setImmediate));
  const {advance, cancel} = clock;
  const {timer} = clock;
  now = clock.now;
  latency = () => 40;
  const net = network(clock, data => latency(data));
  pcs = net.pcs;
  globalThis.RTCPeerConnection = net.Connection;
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
      if (self.autoplay) { freeze(); v.playing = true; self.autoplay = false; } // A new player starts automatically.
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

test('a resync on a slow link ignores messages from the previous run', async () => {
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

test('simultaneous resync requests from both sides leave the party in sync', async () => {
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

test('a guest control used before the host is ready still applies', async () => {
  const w = await wiring({ready: name => name === 'host' ? 2000 : 100});
  await w.advance(1200);
  w.guest.user('play');
  await w.advance(9000);
  assert.match(await w.modes(), /^playing\/playing/);
});

test('an unreachable position stops the engine with an error instead of blocking it', async () => {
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

test('a resync from either side preserves the playing or paused state', async () => {
  for (const side of ['host', 'guest']) for (const playing of [true, false]) {
    const w = await wiring();
    await w.advance(4000);
    if (playing) { w.host.user('play'); await w.advance(3000); }
    void w[side].send({action: 'sync'});
    await w.advance(9000);
    assert.match(await w.modes(), playing ? /^playing\/playing/ : /^paused\/paused/, `${side} ${playing}`);
  }
});

test('random resyncs always leave the party in sync or able to restart', async () => {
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

test('synchronization restarts automatically when a video returns or both open the next episode', async () => {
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
    // Peacock's error screen keeps the page address. Dismissing the screen creates a
    // new player.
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

test('a pause caused by the error page does not leave both players paused', async () => {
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

test('a paused party stays paused when Peacock creates a new player that starts automatically', async () => {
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
    // Opening another episode, in contrast, indicates an intent to play it.
    assert.match(await w.modes(), next ? /^playing\/playing/ : /^paused\/paused/, `${name} ${next}`);
  }
});

test('the error message identifies the computer that entered sleep', async () => {
  for (const name of ['host', 'guest']) {
    const w = await wiring();
    await w.advance(5000);
    const pc = pcs.at(name === 'host' ? -2 : -1), other = pc.channel.other;
    // Chrome closes connections when the computer enters sleep.
    pc.signalingState = pc.channel.readyState = other.readyState = 'closed';
    pc.channel.onclose(); other.onclose();
    await w.advance(1000);
    const own = await w[name].status(), their = await w[name === 'host' ? 'guest' : 'host'].status();
    assert.match(own.error, /this computer/i);
    assert.match(their.error, /other side/);
    assert.match(await w.modes(), /closed\/closed$/);
  }
});

test('a restored connection restarts a stopped party', async () => {
  for (const seconds of [10, 40, 90, 300]) for (const action of ['none', 'pause', 'seek']) {
    const w = await wiring();
    await w.advance(3000);
    w.guest.user('play');
    await w.advance(3000);
    const back = now() + seconds * 1000;
    setLatency(() => Math.max(40, back - now())); // The channel is reliable, so messages are delayed but not lost.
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

test('pairing again during calibration does not block the new session', async () => {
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

test('an early greeting does not cause a heartbeat before the local greeting is sent', async () => {
  const w = await wiring();
  const {sctp} = pcs[1];
  sctp.state = 'connecting';
  await w.advance(250);
  sctp.state = 'connected';
  sctp.onstatechange();
  await w.advance(5000);
  assert.match(await w.modes(), synced);
});

test('the guest sends no heartbeat until the host confirms its greeting', async () => {
  const w = await wiring();
  await w.advance(3000);
  assert.match(await w.modes(), synced);
  const [host, guest] = pcs.map(pc => pc.channel.sent);
  assert.match(host[0], /^hello:/);
  assert.match(guest[0], /^hello:/);
  assert.equal(host[1], 'ping');
  assert.equal(guest[1], 'pong');
});

test('a report on an invalid invitation does not quote the invitation', async () => {
  const w = await wiring();
  const {code} = await w.host.send({action: 'disconnect'}).then(() => w.host.send({action: 'create', localOnly: true, text: ''}))
    .then(async () => { for (;;) { const state = await w.host.status(); if (state.code) return state; await new Promise(done => realTimeout(done, 1)); } });
  await w.guest.send({action: 'disconnect'});
  // Chrome quotes the line that it cannot parse.
  RTCPeerConnection.prototype.setRemoteDescription = async () => {
    throw new Error('Failed to parse SessionDescription. a=candidate:1 1 udp 1 home.example.org 99999 typ host Invalid port');
  };
  await w.guest.send({action: 'join', localOnly: true, text: code});
  await new Promise(done => realTimeout(done, 10));
  const report = await w.guest.send({action: 'report'});
  assert.equal(report.state.phase, 'closed');
  assert.equal(report.state.error, 'Invalid invitation description');
  assert.doesNotMatch(JSON.stringify(report), /example|candidate/);
});
