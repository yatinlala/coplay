// Minimal deterministic reproductions of fixed defects. Each test failed before its
// fix.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { world } from './fuzz.js';
const { Timing } = await import(process.env.TIMING ? pathToFileURL(resolve(process.env.TIMING)) : '../src/sync/timing.ts');

async function playing() {
  const w = world({playing: true});
  w.host.start(); w.guest.start();
  await w.advance(2000);
  return w;
}

test('a backward seek during an ad still applies after the ad', async () => {
  for (const ad of ['host', 'guest']) {
    const w = await playing();
    w.host.user('seek', 300);
    await w.advance(2000);
    w[ad].ad(10000);
    await w.advance(4000);
    w[ad === 'host' ? 'guest' : 'host'].user('seek', 50);
    await w.advance(10000);
    w.converged(true);
    assert.ok(w.host.read().position < 60, `${w.host.read().position}`);
  }
});

test('an exception from the player stops both sides immediately', async () => {
  const w = await playing();
  w.guest.max = 100;
  w.host.user('seek', 101);
  await w.advance(500);
  for (const p of w.both) { assert.equal(p.engine.status().mode, 'stopped'); assert.equal(p.playing, false); }
});

test('a pause or start during a brief unknown phase applies after the phase ends', async () => {
  let w = await playing();
  w.guest.unknown(500);
  await w.advance(100);
  w.host.user('pause');
  await w.advance(600);
  w.converged(false);
  w.host.user('play');
  await w.advance(200);
  w.host.unknown(500);
  await w.advance(6000);
  w.converged(true);
});

test('controls used before the other engine starts are delivered', async () => {
  for (const [early, late] of [['host', 'guest'], ['guest', 'host']]) {
    const w = world();
    w[early].start();
    w[early].user('play');
    await w.advance(1000);
    w[late].start();
    await w.advance(5000);
    w.converged(true);
  }
});

test('a single slow clock sample has no lasting effect on the offset', () => {
  const t = new Timing();
  t.sample(0, 40, 40, 1540); // The reply is delayed by 1.46 s.
  t.sample(2000, 2040, 2040, 2080);
  assert.ok(Math.abs(t.offset) < 1, `${t.offset} ms`);
});

test('waits without a time limit for the other player to start, for example during a long initial ad', async () => {
  for (const [early, late] of [['host', 'guest'], ['guest', 'host']]) {
    const w = world({playing: true});
    w[early].start();
    await w.advance(120000);
    assert.notEqual(w[early].engine.status().mode, 'stopped');
    w[late].start();
    await w.advance(5000);
    w.converged(true);
  }
});

test('drift is corrected soon after a short outage', async () => {
  let back = 0;
  const w = world({playing: true, latency: () => Math.max(40, back - w.time())});
  w.host.start(); w.guest.start();
  await w.advance(20000);
  back = w.time() + 4500;
  await w.advance(5000);
  w.guest.drift(0.4);
  await w.advance(12000);
  w.converged(true);
  assert.ok(w.drift() < 0.1, `drift ${w.drift()}`);
});

test('replies delayed by an outage do not affect the round-trip time and jitter', () => {
  const t = new Timing();
  const sample = (at, rtt) => t.sample(at, at + rtt / 2, at + rtt / 2, at + rtt);
  for (let i = 0; i < 6; i++) sample(i * 2000, 80);
  sample(12000, 4500);
  sample(14000, 2500);
  assert.equal(t.rtt, 80);
  assert.equal(t.jitter, 0);
  // A connection that remains slower must still be measured.
  for (let i = 8; i < 20; i++) sample(i * 2000, 600);
  assert.equal(t.rtt, 600);
});

test('a reloaded player watches the ads before the party position while the other player is in an ad', async () => {
  for (const name of ['host', 'guest']) {
    const w = world({playing: true});
    const self = w[name], other = w[name === 'host' ? 'guest' : 'host'];
    // The other page cannot start its engine during its ad.
    other.breaks.push({at: 500, length: 50000});
    other.seek(700);
    self.breaks.push({at: 500, length: 60000});
    self.start(true, 700);
    await w.advance(1000);
    assert.equal(self.phase, 'ad', name);
    assert.equal(self.playing, true, name);
    await w.advance(50000);
    other.start(true, name === 'host' ? undefined : 700);
    await w.advance(15000);
    assert.deepEqual(w.violations, []);
    w.converged(true);
    assert.ok(Math.abs(w.host.read().position - 700) < 10, `${name} ${w.host.read().position}`);
  }
});

test('a position correction of a paused player does not leave it paused in an ad', async () => {
  const w = world();
  w.host.start(); w.guest.start();
  await w.advance(3000);
  w.converged(false);
  w.guest.breaks.push({at: 100, length: 10000});
  w.guest.link.receive(JSON.stringify({version: 1, session: 'fuzz', content: 'movie', ack: 0,
    message: {kind: 'snapshot', rev: w.guest.engine.status().rev, at: w.time(), position: 200, playing: false}}));
  await w.advance(100);
  assert.equal(w.guest.phase, 'ad');
  assert.equal(w.guest.playing, true);
  await w.advance(20000);
  assert.deepEqual(w.violations, []);
  w.converged(false);
});

test('a paused guest pauses again after an ad without waiting for the host', async () => {
  const w = world();
  w.host.start(); w.guest.start();
  await w.advance(3000);
  w.guest.breaks.push({at: 100, length: 10000});
  w.guest.link.receive(JSON.stringify({version: 1, session: 'fuzz', content: 'movie', ack: 0,
    message: {kind: 'pause', rev: w.guest.engine.status().rev + 1, position: 200}}));
  w.guest.link.receive = () => {}; // The host is unreachable from now on.
  await w.advance(5000);
  assert.equal(w.guest.phase, 'ad');
  assert.equal(w.guest.playing, true);
  await w.advance(5300);
  assert.equal(w.guest.phase, 'content');
  assert.equal(w.guest.playing, false);
  assert.deepEqual(w.violations, []);
});
