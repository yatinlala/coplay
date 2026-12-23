import { generator } from './sim/random.js';
import { scheduler } from './clock.js';
// Random parties generated from a seed. Usage: SEEDS=20000 START=0 node --test
// tests/fuzz.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const { synchronize } = await import(process.env.ENGINE ? pathToFileURL(resolve(process.env.ENGINE)) : '../src/sync/engine.ts');

// Unlike simulation.js, this world uses an ordered channel like the real one, breaks
// at content positions that are reached by playback or seeking, and ads that advance
// only during playback.
export function world({ skew = 0, origin = 0, latency = () => 40, playing = false, seekDelay = () => 100, hidden = '', map = true } = {}) {
  const {now, after, advance} = scheduler();
  const violations = [], log = [];
  // Controls in the order in which the host accepts them, starting with its initial state.
  const accepted = [];

  function video(name) {
    let position = 20, since = 0, listener, buffers = 0, seeking = 0, left = 0, rate = 1, slow = 0, broken = false;
    const p = {
      name, phase: 'content', playing, breaks: [], starts: [], blocked: false, map, max: Infinity, calls: 0,
      get ready() { return p.phase === 'ad' || (!buffers && !seeking); },
      read() {
        const run = p.playing && p.ready && p.phase !== 'ad' ? rate * (now() - since) / 1000 : 0;
        return {contentId: 'movie', phase: p.phase, ready: p.ready, playing: p.playing, position: position + run};
      },
      onIntent(fn) { listener = fn; return () => { listener = undefined; }; },
      pause() { control('pause'); freeze(); rate = 1; slow++; p.playing = false; },
      async play() {
        control('play');
        if (p.blocked) throw new Error('Autoplay denied');
        p.starts.push(now());
        freeze(); p.playing = true;
      },
      seek(to) { control('seek'); move(to); },
      adjust(seconds) {
        control('adjust');
        freeze(); rate = seconds > 0 ? 1.08 : 0.92;
        const key = ++slow;
        after(Math.abs(seconds) / 0.08 * 1000, () => { if (key === slow) { freeze(); rate = 1; } });
      },
      cue(to, running) {
        control('cue');
        freeze();
        p.playing = (running || p.map) && crossing(to) !== undefined;
        move(to);
      },
      ad(ms, landing) {
        if (p.phase === 'ad') { left += ms; return; } // consecutive ads without a gap
        freeze();
        if (landing !== undefined) position = landing;
        p.phase = 'ad';
        log.push(`${now() | 0} ${name} ad ${ms | 0} at ${position}${p.playing ? '' : ' left paused'}`);
        left = ms;
      },
      user(action, to) {
        if (p.phase === 'ad' && action === 'seek') return false;
        log.push(`${now() | 0} ${name} user ${action} ${to ?? ''}`);
        if (action === 'seek') move(to, true); else { freeze(); p.playing = action === 'play'; }
        if (name === 'host' && listener) accepted.push({action, position: to});
        listener?.(action === 'seek' ? {action, position: to} : {action});
        return true;
      },
      buffer(ms) { log.push(`${now() | 0} ${name} buffer ${ms | 0}`); freeze(); buffers++; after(ms, () => { freeze(); buffers--; }); },
      unknown(ms) {
        if (p.phase !== 'content') return;
        log.push(`${now() | 0} ${name} unknown ${ms | 0}`);
        freeze(); p.phase = 'unknown';
        after(ms, () => { if (p.phase === 'unknown') { freeze(); p.phase = 'content'; } });
      },
      drift(seconds) {
        if (!p.playing) return; // A paused video moves only in response to an intent.
        log.push(`${now() | 0} ${name} drift ${seconds}`); freeze(); position = Math.max(0, position + seconds); },
    };
    function freeze() { position = p.read().position; since = now(); }
    function control(what) {
      p.calls++;
      log.push(`${now() | 0} ${name} ${what}`);
      if (p.phase !== 'content') { violations.push(`${what} on ${name} during ${p.phase} at ${now() | 0}`); throw new Error('Controlled during ad'); }
    }
    function crossing(to) {
      const from = p.read().position;
      return p.breaks.find(b => from < b.at && to >= b.at);
    }
    function move(to, byUser = false) {
      if (to > p.max) throw new Error('Invalid position');
      const gap = crossing(to);
      freeze();
      position = to;
      if (gap) {
        // Waiting is permitted before and after an ad, but not in it. Without a map, a paused party
        // cannot avoid it. A user who seeks while the
        // engine has paused the player can still reach a paused ad, which is a known limitation.
        if (!byUser && !p.playing && (p.map || p.engine?.status().desired)) violations.push(`${name} was left paused in an ad at ${now() | 0}`);
        p.breaks = p.breaks.filter(b => b !== gap);
        p.ad(gap.length, to);
        return;
      }
      const mine = ++broken;
      seeking = 1;
      after(seekDelay(), () => { if (mine === broken) { freeze(); seeking = 0; } });
    }
    let step = 0;
    (function poll() {
      const passed = now() - step; step = now();
      if (p.phase === 'ad') {
        if (p.playing && (left -= passed) <= 0) { since = now(); seeking = 0; p.phase = 'content'; log.push(`${now()|0} ${name} ad over`); }
      } else if (p.phase === 'content' && p.playing && p.ready) {
        const at = p.read().position, gap = p.breaks.find(b => at >= b.at && at < b.at + 0.5);
        if (gap) { p.breaks = p.breaks.filter(b => b !== gap); p.ad(gap.length); log.push(`${now()|0} ${name} break`); }
      }
      after(10, poll);
    })();
    return p;
  }

  const channel = from => {
    let busy = 0;
    const link = {
      session: 'fuzz',
      subscribe(receive, lost) { link.receive = receive; link.lost = lost; return () => { link.receive = link.lost = undefined; }; },
      send(text) {
        const m = JSON.parse(text).message;
        if (!['ping', 'pong', 'quality', 'snapshot'].includes(m.kind)) log.push(`${now() | 0} ${from} > ${JSON.stringify(m)}`);
        busy = Math.max(busy, now() + latency());
        after(busy - now(), () => {
          if (m.kind === 'intent' && link.other.receive) accepted.push(m.intent);
          link.other.receive?.(text);
        });
      },
    };
    return link;
  };
  const host = video('host'), guest = video('guest');
  host.link = channel('host'); guest.link = channel('guest');
  host.link.other = guest.link; guest.link.other = host.link;
  host.start = (resume, restored) => { accepted.push({action: host.playing ? 'play' : 'pause'}); host.engine = synchronize('host', host, host.link, {now: () => now() + origin, after: timers('host')}, resume, restored); };
  guest.start = (resume, restored) => { guest.engine = synchronize('guest', guest, guest.link, {now: () => now() + origin + skew, after: timers('guest')}, resume, restored); };
  // Chrome aligns the timers of a hidden tab to whole seconds after the tab has been
  // silent for some time. MUTED=1 models a muted tab, which never counts as audible.
  function timers(name) {
    const grace = process.env.MUTED ? 0 : 5000;
    let silent = 0;
    if (hidden === name) (function listen() {
      const p = name === 'host' ? host : guest;
      silent = p.playing ? 0 : silent + 50;
      after(50, listen);
    })();
    return (ms, callback) => after(hidden === name && silent > grace ? Math.ceil((now() + ms) / 1000) * 1000 - now() : ms, callback);
  }
  const both = [host, guest];
  return {
    host, guest, both, accepted, advance, violations, log, time: () => now(),
    drift: () => Math.abs(host.read().position - guest.read().position),
    converged(playing) {
      const [a, b] = both.map(p => p.engine.status());
      for (const s of [a, b]) assert.notEqual(s.mode, 'stopped', s.error);
      assert.ok(a.mode === 'playing' || a.mode === 'paused', `host ${a.mode}`);
      assert.equal(a.mode, b.mode);
      assert.equal(a.rev, b.rev);
      for (const p of both) assert.equal(p.playing, a.mode === 'playing', `${p.name} playing in ${a.mode}`);
      if (playing !== undefined) assert.equal(a.mode === 'playing', playing, 'intent lost');
      assert.ok(this.drift() < 0.25, `drift ${this.drift()}`);
    },
  };
}

// Let all ads finish, pressing play on any that are paused, then wait for both
// players to settle.
async function settle(w, quiet = 25000) {
  for (const p of w.both) p.breaks = [];
  let calm = 0;
  for (let i = 0; i < 4000 && calm < quiet; i++) {
    for (const p of w.both) if (p.phase === 'ad' && !p.playing) p.user('play');
    await w.advance(500);
    calm = w.both.some(p => p.phase === 'ad') ? 0 : calm + 500;
  }
}

async function chaos(seed) {
  const r = generator(seed);
  const pick = list => list[Math.floor(r(list.length))];
  const base = pick([5, 40, 150, 400]), jitter = pick([0, 30, 200]);
  const slow = pick([80, 300, 2500]);
  let back = 0; // the end of the current outage
  const w = world({
    map: seed % 4 !== 0, // without an ad map, breaks are unknown
    hidden: process.env.UNKNOWN !== '0' && seed % 5 === 0 ? pick(['host', 'guest']) : '',
    skew: (r() - 0.5) * 4e6, origin: -r(5e6), playing: r() < 0.5,
    latency: () => Math.max(base + r(jitter), back - w.time()), seekDelay: () => 30 + r(slow),
  });
  for (const p of w.both) for (let i = r(4); i > 1; i--) p.breaks.push({at: 10 + r(400), length: 200 + r(40000)});
  const weird = process.env.UNKNOWN !== '0' && seed % 2;
  for (const p of r() < 0.5 ? w.both : [w.guest, w.host]) { p.start(); await w.advance(r(400)); }
  for (let i = r(40); i > 0; i--) {
    const p = pick(w.both);
    const x = r();
    if (x < 0.2) p.user('play');
    else if (x < 0.35) p.user('pause');
    else if (x < 0.6) p.user('seek', Math.floor(r(500)));
    else if (x < 0.75) p.ad(pick([60, 1000, 15000, 60000]) * (0.5 + r()));
    else if (x < 0.85) p.buffer(r(5000));
    else if (x < 0.9) p.drift(r(8) - 4);
    else if (x < 0.93 && weird) p.unknown(r(3000));
    else if (x >= 0.95) {
      const ms = 500 + r(12000);
      w.log.push(`${w.time() | 0} outage ${ms | 0}`);
      back = Math.max(back, w.time() + ms);
    }
    await w.advance(r(pick([60, 400, 5000, 20000])));
  }
  await w.advance(Math.max(0, back - w.time()));
  await settle(w, Number(process.env.QUIET ?? 25000));
  try {
    assert.deepEqual(w.violations, []);
    // Both players must follow the last accepted controls, not only match each other.
    const mode = w.accepted.findLast(c => c.action !== 'seek').action, last = w.accepted.at(-1);
    w.converged(mode === 'play');
    if (last.action === 'seek' && mode === 'pause') {
      assert.ok(Math.abs(w.host.read().position - last.position) < 0.3, `paused seek ${last.position} was lost`);
    }
  } catch (e) { e.log = w.log; throw e; }
}

// A single intent near an ad must have exactly its intended effect.
async function deliberate(seed) {
  const r = generator(seed);
  const pick = list => list[Math.floor(r(list.length))];
  const w = world({skew: (r() - 0.5) * 4e6, origin: -r(5e6), playing: r() < 0.5, latency: () => 20 + r(150), seekDelay: () => 30 + r(600)});
  w.host.start(); w.guest.start();
  await w.advance(2000);
  w.host.user('seek', 300);
  await w.advance(4000);
  w.converged();
  let playing = w.host.playing;
  const advertised = pick([[w.host], [w.guest], w.both]);
  if (!playing) { w.host.user('play'); playing = true; await w.advance(4000); }
  const before = w.host.read().position;
  for (const p of advertised) if (p.playing) { p.ad(3000 + r(30000)); await w.advance(r(3000)); }
  await w.advance(r(2500));
  const action = pick(['play', 'pause', 'seek']);
  const able = w.both.filter(p => action !== 'seek' || p.phase === 'content');
  if (!able.length) return;
  const to = Math.floor(r(600));
  pick(able).user(action, to);
  if (action !== 'seek') playing = action === 'play';
  const at = w.time();
  await settle(w, Number(process.env.QUIET ?? 25000));
  // Pressing pause also pauses the ad, so settle() had to press play.
  if (action === 'pause' && w.log.filter(l => l.includes('user play')).some(l => parseInt(l) >= (at | 0))) playing = true;
  try {
    assert.deepEqual(w.violations, []);
    w.converged(playing);
    const position = w.host.read().position, start = action === 'seek' ? to : before;
    // The player that is behind can continue for two seconds (adGrace) to reach the same break.
    assert.ok(position >= start - 0.2 && position <= start + 2.2 + (w.time() - at) / 1000, `${action} ${to} ended at ${position}`);
    if (action === 'seek' && !playing) assert.ok(Math.abs(position - to) < 0.3, `paused seek ${to} ended at ${position}`);
  } catch (e) { e.log = w.log; throw e; }
}

// Issues a command while the player state is briefly unknown.
async function brief(seed) {
  const r = generator(seed), ms = 20 + r(200), pick = list => list[Math.floor(r(list.length))];
  const w = world({skew: (r() - 0.5) * 4e6, playing: true, latency: () => ms});
  w.host.start(); w.guest.start();
  await w.advance(4000);
  w.converged(true);
  const [p, q] = r() < 0.5 ? w.both : [w.guest, w.host];
  const during = r() < 0.5;
  if (during) { p.unknown(50 + r(2500)); await w.advance(r(600)); }
  const action = pick(['play', 'pause', 'seek']), to = Math.floor(r(400));
  (r() < 0.7 ? q : p).user(action, to);
  if (!during) { await w.advance(r(1500)); p.unknown(50 + r(2500)); }
  await w.advance(15000);
  try {
    assert.deepEqual(w.violations, []);
    w.converged(action !== 'pause');
  } catch (e) { e.log = w.log; throw e; }
}

// For any valid or damaged input, the engine must never control an ad and must
// either keep working or stop completely.
async function hostile(seed) {
  const r = generator(seed), pick = list => list[Math.floor(r(list.length))];
  const w = world({skew: (r() - 0.5) * 4e6, playing: r() < 0.5});
  const victim = pick(w.both);
  for (const p of w.both) p.max = 5000;
  victim.start();
  victim.link.other.receive = undefined; // The simulated attacker does not process replies.
  if (r() < 0.5) victim.breaks.push({at: 10 + r(100), length: 1000 + r(20000)});
  const n = () => pick([0, 1, 2, 3, 5, -1, 20, 100, 4999, 1e7, 1e300, -9e15, 9e15, w.time(), w.time() + r(1000), null, 'x', 1.5]);
  const b = () => pick([true, true, false, false, 1, null]);
  for (let i = 0; i < 150; i++) {
    const rev = r() < 0.6 ? victim.engine.status().rev + pick([0, 0, 1, 1, 2]) : n();
    const t = r() < 0.5 ? w.time() : n();
    const message = pick([
      {kind: 'ping', t0: n()}, {kind: 'quality', rtt: n(), jitter: n()}, {kind: 'ready', rev}, {kind: 'resync', rev},
      {kind: 'intent', seq: n(), intent: pick([{action: 'play'}, {action: 'pause'}, {action: 'seek', position: n()}, null, 5])},
      {kind: 'pong', t0: t, t1: t, t2: t}, {kind: 'prepare', rev, position: n(), play: b(), grace: b()},
      {kind: 'start', rev, at: t}, {kind: 'pause', rev, position: n()},
      {kind: 'snapshot', rev, position: n(), at: t, playing: b()}, {kind: 'ad', on: b(), position: n()}, {kind: pick(['bogus', '__proto__'])}, null, []]);
    let text = JSON.stringify({version: 1, session: 'fuzz', content: 'movie', ack: pick([0, 0, 0, 99]), message});
    // Skip most inputs whose only effect is to stop the engine.
    const { decode } = await import('../src/sync/protocol.ts');
    try { decode(text, 'fuzz', 'movie', victim.name); } catch { if (r() < 0.995) continue; if (r() < 0.5) text = pick(['', '[', 'null', '[]', '"x"', '{"version":1}', text.slice(0, r(text.length))]); }
    victim.link.receive?.(text);
    await w.advance(r(pick([1, 100, 800])));
  }
  victim.breaks = [];
  if (victim.phase === 'ad' && !victim.playing) victim.user('play');
  await w.advance(700000); // longer than adTimeout
  try {
    assert.deepEqual(w.violations, []);
    const { mode } = victim.engine.status(), state = victim.read();
    assert.ok(['stopped', 'playing', 'paused'].includes(mode), `the engine remained in ${mode}`);
    if (mode !== 'stopped') assert.equal(state.playing, mode === 'playing');
  } catch (e) { e.log = w.log; throw e; }
}

if (process.argv[1]?.endsWith('fuzz.js')) for (const [name, run] of Object.entries({chaos, deliberate, brief, hostile})) {
  test(`${name}: random parties converge`, async () => {
    const first = Number(process.env.START ?? 0), count = Number(process.env.SEEDS ?? 1000);
    const failures = [];
    const kinds = {};
    for (let seed = first; seed < first + count; seed++) {
      try { await run(seed); } catch (e) {
        const kind = e.message.split('\n')[0].replace(/[\d.]+/g, '#');
        (kinds[kind] ??= []).push(seed);
        failures.push(seed);
        if (count === 1) console.log([...e.log ?? [], e.message].join('\n'));
      }
    }
    for (const [k, seeds] of Object.entries(kinds)) console.log(name, seeds.length, k, 'seeds', seeds.slice(0, 6).join(' '));
    assert.equal(failures.length, 0, `${failures.length} of ${count} failed`);
  });
}
