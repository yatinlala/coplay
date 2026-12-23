import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { profile } from '../browser';
import { apart, connect, fixture, synced, watch } from '../party';

// Run these tests through lab.sh, which describes the network.
const sh = command => execFileSync('sh', ['-c', command], {stdio: ['ignore', 'pipe', 'inherit']}).toString();
const never = 10000;
let media;

test.beforeAll(async ({}, info) => {
  const clip = info.outputPath('clip.webm');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i',
    'testsrc2=size=160x90:rate=10:duration=600', '-g', '10', '-b:v', '60k', '-c:v', 'libvpx', clip]);
  media = (await readFile(clip)).toString('base64');
});
// Sets the delay in each direction in ms, followed by additional netem options.
const line = (delay, extra = '') => sh(`for w in wa wb; do ip netns exec inet tc qdisc replace dev $w root netem delay ${delay / 2}ms ${extra} limit 5000; done`);
test.beforeEach(() => {
  line(30);
  sh(`for h in a b; do ip netns exec r$h nft flush chain ip nat out; ip netns exec r$h nft add rule ip nat out oifname wan masquerade;
    ip -n inet link set w$h up; ip -n r$h link set wan up; ip -n $h link set lan up; ip -n $h route replace default via $(ip -n r$h -4 -o addr show lan | sed 's/.*inet \\([0-9.]*\\).*/\\1/'); done`);
});

async function party(run, {playing = true, turn = false} = {}) {
  const [a, b] = await Promise.all(['a', 'b'].map(h => profile(`/run/lab/browser-${h}`)));
  try {
    const host = await watch(a, fixture(media, never, true, 590), undefined, false);
    const guest = await watch(b, fixture(media, never, true, 590), undefined, false);
    if (turn) {
      for (const side of [host, guest]) await side.pair.check('#relay');
      await host.pair.fill('#server', JSON.stringify({urls: 'turn:100.64.0.1:3478', username: 'lab', credential: 'only-in-this-lab'}));
      await host.pair.check('#remember');
    }
    await connect(host, guest);
    const sides = [host, guest];
    if (playing !== null) await synced(sides, 'In sync · paused');
    if (playing) {
      await native(host, 'play');
      await synced(sides, 'In sync · playing');
      await host.page.waitForTimeout(3000);
    }
    await run(host, guest);
  } catch (error) {
    for (const [i, context] of [a, b].entries()) {
      const pair = context.pages().find(p => p.url().includes('pair.html'));
      if (pair) console.log('AB'[i], await save({pair}));
    }
    throw error;
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
}
const native = (side, action) => side.page.evaluate(action => { void document.querySelector('video')[action](); }, action);
const gap = (a, b) => apart(a, b, never, never);
const save = async side => { const r = await side.pair.evaluate(() => chrome.tabs.sendMessage(Number(new URL(location.href).searchParams.get('tab')), {action: 'report'})); return r.events.join('\n'); };
const states = sides => Promise.all(sides.map(s => s.pair.locator('#status').textContent()));

test('two homes behind ordinary routers connect directly and stay in sync', async () => {
  await party(async (host, guest) => {
    await expect(host.pair.locator('#detail')).toHaveText(/srflx|prflx/);
    expect(await gap(host, guest)).toBeLessThan(0.25);
    await native(guest, 'pause');
    await synced([host, guest], 'In sync · paused');
    expect(await gap(host, guest)).toBeLessThan(0.2);
  });
});

test('a connection with delay, packet loss and jitter stays in sync', async () => {
  line(200, '40ms distribution normal loss 5%');
  await party(async (host, guest) => {
    for (let i = 0; i < 4; i++) {
      await native(i % 2 ? host : guest, i % 2 ? 'play' : 'pause');
      await synced([host, guest], i % 2 ? 'In sync · playing' : 'In sync · paused');
      await host.page.waitForTimeout(4000);
      expect(await gap(host, guest)).toBeLessThan(0.35);
    }
  });
});

// Defines how to interrupt and restore each part of the network. Every case must
// recover without new pairing codes.
const cuts = {
  'the internet': ['ip -n inet link set wa down', 'ip -n inet link set wa up'],
  // The routers detect no failure. Packets are dropped along the path.
  'silently the line': ['ip netns exec inet tc qdisc replace dev wa root netem loss 100%', 'ip netns exec inet tc qdisc replace dev wa root netem delay 15ms'],
  "one side's Wi-Fi": ['ip -n a link set lan down; ip -n a addr flush dev lan', 'ip -n a link set lan up; ip -n a addr add 192.168.1.2/24 dev lan; ip -n a route replace default via 192.168.1.1'],
};
for (const [name, [cut, mend]] of Object.entries(cuts)) for (const seconds of (process.env.OUTAGES ?? '5,40,150').split(',').map(Number)) {
  test(`losing ${name} for ${seconds} s recovers automatically`, async () => {
    await party(async (host, guest) => {
      sh(cut);
      await host.page.waitForTimeout(seconds * 1000);
      if (seconds > 12) {
        expect(await states([host, guest])).toEqual(['Reconnecting…', 'Reconnecting…']);
        for (const side of [host, guest]) await expect(side.page.locator('[data-coplay]')).toContainText('reconnecting automatically');
      }
      sh(mend);
      const start = Date.now();
      await expect(guest.pair.locator('#status')).toHaveText('Direct P2P', {timeout: 30000});
      await expect(host.pair.locator('#status')).toHaveText('Direct P2P', {timeout: 60000});
      await synced([host, guest], 'In sync · playing');
      console.log(`${name} ${seconds} s: back after ${((Date.now() - start) / 1000).toFixed(1)} s`);
      await host.page.waitForTimeout(3000);
      expect(await gap(host, guest)).toBeLessThan(0.3);
      await native(guest, 'pause');
      await synced([host, guest], 'In sync · paused');
    });
  });
}

test('repeated pairing succeeds on a poor connection', async () => {
  line(200, '40ms distribution normal loss 5%');
  const [a, b] = await Promise.all(['a', 'b'].map(h => profile(`/run/lab/browser-${h}`)));
  try {
    const host = await watch(a, fixture(media, never), undefined, false);
    const guest = await watch(b, fixture(media, never), undefined, false);
    for (let i = 0; i < 25; i++) {
      await connect(host, guest);
      for (const side of [host, guest]) await expect(side.pair.locator('#status')).toHaveText('Direct P2P', {timeout: 15000});
      for (const side of [host, guest]) {
        await side.pair.click('#reset');
        await expect(side.pair.locator('#status')).toHaveText('Pair two browsers');
      }
    }
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});

test('controls used during an outage apply after the connection returns', async () => {
  await party(async (host, guest) => {
    sh(cuts['silently the line'][0]);
    await native(guest, 'pause');
    await host.page.waitForTimeout(20000);
    sh(cuts['silently the line'][1]);
    await expect.poll(() => host.page.evaluate(() => document.querySelector('video').paused), {timeout: 40000}).toBe(true);
    await synced([host, guest], 'In sync · paused');
    expect(await gap(host, guest)).toBeLessThan(0.2);
  });
});

test('routers that prevent a direct connection cause a clear error message', async () => {
  sh('for h in a b; do ip netns exec r$h nft flush chain ip nat out; ip netns exec r$h nft add rule ip nat out oifname wan masquerade fully-random; done');
  await party(async (host, guest) => {
    for (const side of [host, guest]) {
      await expect(side.pair.locator('#status')).toHaveText('Pair again', {timeout: 60000});
      console.log(await side.pair.locator('#detail').textContent());
    }
    await expect(host.pair.locator('#detail')).toContainText('No direct path');
  }, {playing: null});
});

for (const blocked of [false, true]) test(`TURN backup: ${blocked ? 'relays when direct traffic is blocked' : 'prefers a direct path'}`, async () => {
  // Block forwarding, but not traffic to and from the relay on the router itself.
  if (blocked) sh('ip netns exec inet sysctl -qw net.ipv4.ip_forward=0');
  try {
    await party(async (host, guest) => {
      for (const s of [host, guest]) {
        await expect(s.pair.locator('#status')).toHaveText(blocked ? 'TURN relay' : 'Direct P2P');
        const report = await s.pair.evaluate(() => chrome.tabs.sendMessage(Number(new URL(location.href).searchParams.get('tab')), {action: 'report'}));
        expect(JSON.stringify(report)).not.toContain('only-in-this-lab');
      }
      await native(guest, 'pause');
      await synced([host, guest], 'In sync · paused');
      expect(await gap(host, guest)).toBeLessThan(.25);
      await host.pair.click('#reset');
      await host.pair.reload();
      await expect(host.pair.locator('#relay')).toBeChecked();
      await expect(host.pair.locator('#server')).toHaveValue('');
      await host.pair.click('#forget');
      await host.pair.reload();
      await expect(host.pair.locator('#relay')).not.toBeChecked();
    }, {turn: true});
  } finally {
    if (blocked) sh('ip netns exec inet sysctl -qw net.ipv4.ip_forward=1');
  }
});
