import test from 'node:test';
import assert from 'node:assert/strict';
import { party } from './simulation.js';
import { Timing } from '../src/sync/timing.ts';
import { decode } from '../src/sync/protocol.ts';

function aligned(p, playing) {
  for (const player of [p.host, p.guest]) {
    assert.equal(player.engine.status().mode, playing ? 'playing' : 'paused');
    assert.equal(player.playing, playing);
  }
  assert.ok(p.drift() < 0.25, `drift ${p.drift()}s`);
  if (playing) assert.ok(Math.abs(p.host.starts.at(-1) - p.guest.starts.at(-1)) < 150);
}

test('clock math excludes processing time and rejects high-latency offset outliers', () => {
  const t = new Timing();
  t.sample(0, 300040, 300060, 100);
  assert.equal(t.rtt, 80);
  assert.equal(t.offset, 300000);
  t.sample(1000, 301040, 301040, 1800);
  assert.equal(t.offset, 300000);
  assert.ok(t.jitter > 0);
});

for (const skew of [-300000, 300000]) {
  test(`both users control play, pause and seek with ${skew} ms clock skew and jitter`, async () => {
    const p = party({skew, latency: n => 80 + (n * 17 % 60)});
    await p.advance(1500);
    for (const user of [p.host, p.guest]) {
      user.user('play');
      await p.advance(1800);
      aligned(p, true);
      user.user('seek', 120);
      await p.advance(1800);
      aligned(p, true);
      assert.ok(p.host.read().position >= 120 && p.host.read().position < 122);
      user.user('pause');
      await p.advance(500);
      aligned(p, false);
      user.user('seek', 45);
      await p.advance(1400);
      aligned(p, false);
      assert.equal(p.host.read().position, 45);
    }
    assert.equal(p.messages.filter(m => m.packet.message.kind === 'intent').length, 4);
    assert.equal(p.host.starts.length, 4);
    assert.equal(p.guest.starts.length, 4);
  });
}

test('a player that stops short of the target is placed again', async () => {
  for (const user of ['host', 'guest']) for (const other of ['host', 'guest']) for (const playing of [false, true]) {
    const p = party();
    await p.advance(1000);
    if (playing) { p.host.user('play'); await p.advance(1500); }
    p[other].short = 2;
    p[user].user('seek', 300);
    await p.advance(8000);
    aligned(p, playing);
    assert.ok(p[other].read().position >= 299.9, `${user} ${other} ${p[other].read().position}`);
  }
});

test('a late pause cancels a scheduled start, and duplicate and stale messages have no effect', async () => {
  const p = party();
  await p.advance(1000);
  p.guest.user('play');
  await p.advance(220);
  assert.equal(p.guest.engine.status().mode, 'scheduled');
  p.guest.user('pause');
  await p.advance(200);
  const rev = p.host.engine.status().rev;
  for (const event of [...p.messages].reverse()) event.deliver();
  await p.advance(1200);
  aligned(p, false);
  assert.equal(p.host.engine.status().rev, rev);
  assert.equal(p.host.starts.length + p.guest.starts.length, 0);
});

test('simultaneous controls and out-of-order guest seeks converge on the newest intent', async () => {
  const p = party({latency: (_, m) => m.kind === 'intent' && m.seq === 1 ? 400 : 40});
  await p.advance(1000);
  p.host.user('play');
  p.guest.user('seek', 100);
  p.guest.user('seek', 200);
  await p.advance(1200);
  aligned(p, true);
  assert.ok(p.host.read().position >= 200);
  assert.equal(p.host.starts.length, 1);
});

test('a seek waits for the slower player before playback restarts', async () => {
  const p = party({playing: true});
  await p.advance(1000);
  p.guest.seekDelay = 3000;
  p.host.user('seek', 400);
  await p.advance(2900);
  assert.ok(!p.host.playing && !p.guest.playing);
  await p.advance(1000);
  aligned(p, true);
});

test('small drift is corrected by speed, large drift by seeking, and buffering is recoverable', async () => {
  const p = party({playing: true});
  await p.advance(1200);
  for (const error of [0.21, -0.3, 0.9, 0.1]) {
    p.guest.drift(error);
    await p.advance(20000);
    assert.ok(p.drift() < 0.07, `${error}: ${p.drift()}`);
  }
  assert.equal(p.guest.seeks.length, 1); // only for the 0.9 s error
  assert.equal(p.host.starts.length, 1);
  p.guest.buffer(3000);
  await p.advance(6000);
  aligned(p, true);
  p.host.buffer(3000);
  await p.advance(15000);
  aligned(p, true);
  const { length } = p.guest.seeks, { length: adjusts } = p.guest.adjusts;
  await p.advance(60000);
  aligned(p, true);
  assert.equal(p.guest.seeks.length, length);
  assert.equal(p.guest.adjusts.length, adjusts);
});

test('a video that loads for half a minute delays the other player without stopping it', async () => {
  for (const side of ['host', 'guest']) {
    const p = party({playing: true});
    await p.advance(2000);
    p[side].buffer(30000);
    await p.advance(25000);
    assert.ok(!p.host.playing && !p.guest.playing);
    assert.notEqual(p.host.engine.status().mode, 'stopped');
    await p.advance(15000);
    aligned(p, true);
    assert.ok(p.host.read().position < 33, 'the host must not skip ahead');
  }
});

test('seek timeout, play rejection, content mismatch and disconnect stop both sides', async () => {
  for (const failure of ['timeout','blocked','disconnect','mismatch']) {
    const p = party({guestContent: failure === 'mismatch' ? 'other' : 'movie'});
    await p.advance(1000);
    if (failure === 'timeout') p.guest.buffer(90000);
    if (failure === 'blocked') p.guest.blocked = true;
    if (failure !== 'mismatch') p.host.user('play');
    await p.advance(200);
    if (failure === 'disconnect') p.disconnect();
    await p.advance(failure === 'timeout' ? 65000 : 15000);
    for (const player of [p.host,p.guest]) {
      assert.equal(player.engine.status().mode, 'stopped', failure);
      assert.ok(player.engine.status().error);
      assert.equal(player.playing, false);
    }
  }
});

test('ads are never controlled, and the other player waits until both can resume together', async () => {
  for (const [hostAd, guestAd, gap] of [[0, 30000, 0], [30000, 0, 0], [60000, 15000, 100], [15000, 90000, 1500], [20000, 20000, 0]]) {
    const p = party({playing: true});
    await p.advance(3000);
    const before = p.host.read().position;
    if (hostAd) p.host.ad(hostAd);
    await p.advance(gap);
    if (guestAd) p.guest.ad(guestAd);
    await p.advance(5000);
    for (const [player, ad] of [[p.host, hostAd], [p.guest, guestAd]]) {
      if (!ad) assert.equal(player.playing, false);
      assert.notEqual(player.engine.status().mode, 'stopped');
    }
    await p.advance(Math.max(hostAd, guestAd) + gap);
    aligned(p, true);
    assert.ok(p.host.read().position >= before);
    assert.ok(p.host.read().position < before + 10);
  }
});

test('the party recovers from a break after the shared restart, consecutive ads and a seek into ads', async () => {
  const p = party({playing: true});
  await p.advance(3000);
  p.host.ad(15000);
  await p.advance(15000);
  p.host.ad(15000); // content appears briefly, then a second ad starts
  await p.advance(20000);
  aligned(p, true);
  p.guest.breakAt = 100;
  p.guest.adLength = 30000;
  p.host.user('seek', 200);
  await p.advance(5000);
  assert.equal(p.guest.phase, 'ad');
  assert.equal(p.host.playing, false);
  await p.advance(30000);
  aligned(p, true);
  assert.ok(p.host.read().position >= 200 && p.host.read().position < 210);
});

test('controls during an ad apply to both players after it', async () => {
  for (const user of ['host', 'guest']) {
    const p = party({playing: true});
    await p.advance(3000);
    p.guest.ad(20000);
    await p.advance(5000);
    p[user].user('pause');
    await p.advance(1000);
    if (user === 'guest') p.guest.user('play'), await p.advance(300), p.guest.user('pause');
    await p.advance(20000);
    aligned(p, false);
  }
  const p = party();
  await p.advance(1500);
  p.guest.ad(20000);
  await p.advance(5000);
  p.host.user('seek', 300);
  p.host.user('play');
  await p.advance(20000);
  aligned(p, true);
  assert.ok(p.host.read().position >= 300);
});

test('an endless ad, an unknown player state or a disconnect during an ad stops the engine without controlling the ad', async () => {
  for (const failure of ['endless', 'unknown', 'disconnect']) {
    const p = party({playing: true});
    await p.advance(3000);
    if (failure === 'unknown') p.guest.phase = 'unknown';
    else p.guest.ad(1e7);
    await p.advance(5000);
    if (failure === 'disconnect') p.disconnect();
    await p.advance(failure === 'endless' ? 680000 : 70000);
    assert.equal(p.guest.engine.status().mode, 'stopped', failure);
    assert.equal(p.host.engine.status().mode, 'stopped', failure);
    assert.equal(p.host.playing, false);
    assert.equal(p.guest.playing, true);
  }
});

test('reject oversized, malformed, wrong-version, wrong-session and wrong-direction input', () => {
  const packet = {version: 1, session: 'a', content: 'movie', ack: 0, message: {kind: 'ping', t0: 0}};
  const read = text => decode(text, 'a', 'movie', 'host');
  assert.doesNotThrow(() => read(JSON.stringify(packet)));
  for (const text of ['x'.repeat(3000), '{', 'null', ...[
    {version: 2}, {session: 'b'}, {content: 'b'}, {message: {kind: 'pause', rev: 1, position: 5}},
    {message: {kind: 'intent', seq: 2, intent: {action: 'seek', position: -1}}},
    {message: {kind: 'ping', t0: '123'}}, {message: {kind: 'bogus'}},
  ].map(overrides => JSON.stringify({...packet, ...overrides}))]) assert.throws(() => read(text));
});

test('a slow correction causes one shared restart instead of repeated seeks to a moving target', async () => {
  const p = party({playing: true});
  await p.advance(1200);
  p.guest.seekDelay = 900;
  p.guest.drift(-2);
  await p.advance(20000);
  aligned(p, true);
  assert.equal(p.guest.seeks.length, 2);
  assert.equal(p.host.starts.length, 2);
  assert.equal(p.messages.filter(m => m.packet.message.kind === 'resync').length, 1);
});

test('rapid interleaved controls converge across 100 repeatable network schedules', async () => {
  for (let seed = 0; seed < 100; seed++) {
    let x = seed;
    function random(n) {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
      return x % n;
    }
    const p = party({latency: () => random(180), playing: !!random(2)});
    await p.advance(1500);
    for (let i = 0; i < 35; i++) {
      const user = random(100) > 50 ? p.host : p.guest;
      user.user(['play','pause','seek'][random(3)], random(500));
      await p.advance(random(350));
    }
    await p.advance(5000);
    assert.equal(p.host.engine.status().rev, p.guest.engine.status().rev, `seed ${seed}`);
    aligned(p, p.host.playing);
  }
});

test('a pong arriving after the next sampling interval still calibrates the guest', async () => {
  const p = party({playing: true, latency: 1100});
  await p.advance(15000);
  aligned(p, true);
  assert.equal(p.guest.engine.status().rtt, 2200);
});
