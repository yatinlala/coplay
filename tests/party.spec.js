import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { profile, openPopup } from './browser';
import { apart, at, connect, fixture, synced, watch } from './party';

let media;
test.beforeAll(async ({}, info) => {
  const clip = info.outputPath('clip.webm');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i',
    'testsrc2=size=160x90:rate=20:duration=95', '-g', '20', '-c:v', 'libvpx', clip]);
  media = (await readFile(clip)).toString('base64');
});

test('two packaged extensions stay in sync through native controls with different ad offsets', async () => {
  test.setTimeout(120000);
  const [a, b] = await Promise.all([profile(), profile()]);
  const never = 1000;
  try {
    const host = await watch(a, fixture(media, 20));
    const guest = await watch(b, fixture(media, never));
    await host.page.evaluate(() => { document.querySelector('video').currentTime = 35.5; });
    await connect(host, guest);
    const both = [host, guest];
    await synced(both, 'In sync · paused');
    expect(await apart(host, guest, 20, never)).toBeLessThan(0.2);

    // The guest starts playback with a native control.
    await guest.page.bringToFront();
    await host.page.bringToFront();
    await guest.page.evaluate(() => { void document.querySelector('video').play(); });
    await synced(both, 'In sync · playing');
    await host.page.waitForTimeout(3000);
    expect(await apart(host, guest, 20, never)).toBeLessThan(0.3);

    // The host pauses between whole seconds. Both players must reach the fractional
    // position.
    await host.page.evaluate(() => document.querySelector('video').pause());
    await synced(both, 'In sync · paused');
    await host.page.waitForTimeout(500);
    expect(await apart(host, guest, 20, never)).toBeLessThan(0.2);

    // The guest seeks backwards across the host's ad, then forwards again.
    for (const target of [8, 50]) {
      await guest.page.evaluate(value => {
        const s = document.querySelector('input');
        s.dispatchEvent(new MouseEvent('mousedown', {bubbles: true}));
        s.value = value;
        s.dispatchEvent(new Event('input', {bubbles: true}));
        s.dispatchEvent(new MouseEvent('mouseup', {bubbles: true}));
      }, target);
      await expect.poll(async () => Math.abs((await at(host, 20)).content - target)).toBeLessThan(0.2);
      await synced(both, 'In sync · paused');
      expect(await apart(host, guest, 20, never)).toBeLessThan(0.2);
    }
    const popup = await openPopup(host.page);
    await expect(popup.locator('#title')).toHaveText('In sync · paused');
    await popup.click('#resync');
    await synced(both, 'In sync · paused');
    await popup.click('#disconnect');
    await expect(popup.locator('#pair')).toBeVisible();
    await expect(guest.pair.locator('#status')).toHaveText('Pair again', {timeout: 18000});
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});

test('the same episode opened through different links synchronizes', async () => {
  const [a, b] = await Promise.all([profile(), profile()]);
  const id = '4ee84e1e-245a-3000-8000-00000000abcd';
  try {
    const host = await watch(a, fixture(media, 20), `/watch/playback/vod/_/${id}`);
    const guest = await watch(b, fixture(media, 20), `/watch/playback/vod/GMO_00000000100_01/${id.toUpperCase()}`);
    await connect(host, guest);
    await synced([host, guest], 'In sync · paused');
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});

test('different videos do not synchronize', async () => {
  const [a, b] = await Promise.all([profile(), profile()]);
  try {
    const host = await watch(a, fixture(media, 20));
    const guest = await watch(b, fixture(media, 20), '/watch/playback/vod/other');
    await connect(host, guest);
    await synced([host, guest], /^Sync stopped/);
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});

async function party2(adA, adB, run) {
  const [a, b] = await Promise.all([profile(), profile()]);
  try {
    const host = await watch(a, fixture(media, adA, false));
    const guest = await watch(b, fixture(media, adB, false));
    await connect(host, guest);
    await synced([host, guest], 'In sync · paused');
    await run(host, guest);
    for (const side of [host, guest]) {
      expect(await side.page.evaluate(() => controlled)).toEqual([]);
    }
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
}
const native = (side, action) => side.page.evaluate(action => { void document.querySelector('video')[action](); }, action);
// Performs a trusted click, from which the adapter reads the selected second.
async function pick(side, target) {
  const slider = side.page.locator('input');
  const {width, height} = await slider.boundingBox();
  await side.page.bringToFront();
  await slider.click({position: {x: 8 + (width - 16) * target / 80, y: height / 2}});
}

test('a drag while paused moves the other player only after the release', async () => {
  await party2(1000, 1000, async (host, guest) => {
    const at = side => side.page.evaluate(() => {
      const v = document.querySelector('video');
      return {second: v.currentTime, paused: v.paused};
    });
    for (const [side, other, target] of [[host, guest, 50], [guest, host, 20]]) {
      const start = (await at(other)).second;
      await side.page.bringToFront();
      const box = await side.page.locator('input').boundingBox();
      const x = second => box.x + 8 + (box.width - 16) * second / 80, y = box.y + box.height / 2;
      await side.page.mouse.move(x(start), y);
      await side.page.mouse.down();
      for (const second of [30, 60, 40, target]) {
        await side.page.mouse.move(x(second), y, {steps: 5});
        for (let i = 0; i < 8; i++) {
          expect(await at(other)).toEqual({second: start, paused: true});
          await side.page.waitForTimeout(100);
        }
      }
      await side.page.mouse.up();
      await expect.poll(async () => Math.abs((await at(side)).second - target)).toBeLessThan(1.6);
      await expect.poll(async () => Math.abs((await at(side)).second - (await at(other)).second)).toBeLessThan(.1);
      await synced([host, guest], 'In sync · paused');
      expect((await at(side)).paused && (await at(other)).paused).toBe(true);
    }
  });
});

for (const [name, adA, adB] of [['host', 5, 1000], ['guest', 1000, 5], ['both', 5, 5]]) {
  test(`${name} ad break: the other player waits, then both resume together`, async () => {
    test.setTimeout(90000);
    await party2(adA, adB, async (host, guest) => {
      await native(host, 'play');
      const sides = [host, guest];
      if (name !== 'both') {
        const [waiting] = name === 'host' ? [guest] : [host];
        await expect(waiting.pair.locator('#sync')).toHaveText(/Waiting for their ad/, {timeout: 20000});
        await expect(waiting.page.locator('[data-coplay]')).toContainText('Waiting for their ad');
        await expect.poll(() => waiting.page.evaluate(() => document.querySelector('video').paused)).toBe(true);
      } else {
        await expect(host.pair.locator('#sync')).toHaveText(/Ad break/, {timeout: 20000});
        await expect(guest.pair.locator('#sync')).toHaveText(/Ad break/, {timeout: 3000});
      }
      await synced(sides, 'In sync · playing');
      for (const side of sides) await expect(side.page.locator('[data-coplay]')).toHaveCount(0, {timeout: 6000});
      await host.page.waitForTimeout(3000);
      await synced(sides, 'In sync · playing');
      expect(await apart(host, guest, adA, adB)).toBeLessThan(0.3);
      const {content} = await at(host, adA);
      expect(content).toBeGreaterThan(5);
      expect(content).toBeLessThan(14);
      if (name !== 'host') return;
      // Seek back and play across the watched break. The player skips it, and both
      // sides remain in sync.
      await pick(guest, 2);
      await expect.poll(async () => (await at(host, adA)).content).toBeLessThan(5);
      await expect.poll(async () => (await at(host, adA)).content, {timeout: 20000}).toBeGreaterThan(9);
      await synced(sides, 'In sync · playing');
      expect(await apart(host, guest, adA, adB)).toBeLessThan(0.3);
    });
  });
}

test('a seek across unwatched breaks plays both ads and reaches the same position on both sides', async () => {
  test.setTimeout(90000);
  await party2(20, 30, async (host, guest) => {
    await native(host, 'play');
    await synced([host, guest], 'In sync · playing');
    await pick(host, 50);
    await expect(guest.pair.locator('#sync')).toHaveText(/Ad break|Waiting/, {timeout: 5000});
    await synced([host, guest], 'In sync · playing');
    await host.page.waitForTimeout(2000);
    expect(await apart(host, guest, 20, 30)).toBeLessThan(0.3);
    const {content} = await at(host, 20);
    expect(content).toBeGreaterThan(49);
    expect(content).toBeLessThan(60);
  });
});

test('pairing during an ad waits for the ad to end, then starts automatically', async () => {
  test.setTimeout(60000);
  const [a, b] = await Promise.all([profile(), profile()]);
  try {
    const host = await watch(a, fixture(media, 1, false));
    const guest = await watch(b, fixture(media, 1000));
    await native(host, 'play');
    await host.page.waitForSelector('[data-testid=countdown]');
    await connect(host, guest);
    await expect(host.pair.locator('#sync')).toHaveText(/Waiting for your video/);
    await expect(guest.pair.locator('#sync')).toHaveText(/Waiting for the other player/);
    await synced([host, guest], 'In sync · playing');
    await host.page.waitForTimeout(2500);
    expect(await apart(host, guest, 1, 1000)).toBeLessThan(0.3);
    expect(await host.page.evaluate(() => controlled)).toEqual([]);
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});

test('the party continues after either tab reloads and after a tab is closed and opened again', async () => {
  test.setTimeout(120000);
  const [a, b] = await Promise.all([profile(), profile()]);
  try {
    const [host, guest] = await Promise.all([watch(a, fixture(media, 1000)), watch(b, fixture(media, 1000))]);
    const sides = [host, guest];
    await connect(host, guest);
    await synced(sides, 'In sync · paused');
    await pick(host, 30);
    await expect.poll(async () => (await at(guest, 1000)).content).toBeGreaterThan(29);
    await synced(sides, 'In sync · paused');
    // The simulated page loads paused at 0.
    for (const side of sides) {
      await side.page.reload();
      for (const s of sides) await expect.poll(async () => Math.abs((await at(s, 1000)).content - 30), {timeout: 15000}).toBeLessThan(1);
      await synced(sides, 'In sync · paused');
    }
    await native(guest, 'play');
    await synced(sides, 'In sync · playing');
    for (const side of sides) {
      const before = (await at(side, 1000)).content;
      await side.page.reload();
      await expect.poll(async () => { const s = await at(side, 1000); return !s.paused && s.content > before - 1; }, {timeout: 15000}).toBe(true);
      await synced(sides, 'In sync · playing');
      expect(await apart(host, guest, 1000, 1000)).toBeLessThan(0.3);
    }
    await native(host, 'pause');
    await synced(sides, 'In sync · paused');
    const {content} = await at(host, 1000);
    const url = guest.page.url();
    const next = await b.newPage();
    await next.route('**/*', route => route.fulfill({contentType: 'text/html', body: fixture(media, 1000)}));
    await guest.page.close();
    await expect(host.pair.locator('#sync')).toHaveText(/^Waiting for the other player/, {timeout: 10000});
    await next.goto(url);
    await synced([host], 'In sync · paused');
    expect(Math.abs((await at({page: next}, 1000)).content - content)).toBeLessThan(0.3);
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});
