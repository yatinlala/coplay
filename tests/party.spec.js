import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { profile, openPopup } from './browser';

// Stands in for Peacock, following live recordings: content seconds on the
// scrubber, whole-second seeks committed on mouseup, a 10.06 s ad in raw time.
// Crossing an unwatched ad plays it first (paused if paused) and then lands on
// the target. Afterwards the scrubber returns at 0, then runs 17 s ahead until
// the next seek. Playing up to a watched ad jumps just past it. Landing on its
// edge replays it without a countdown, which is never acceptable.
function fixture(media, adBefore, watched = true) {
  return `<style>input{width:600px}</style>
    <video id="core-video-shaka" muted src="data:video/webm;base64,${media}"></video>
    <div id="bar"><input type="range" data-testid="scrubber-bar" min="0" max="80" value="0"></div>
    <div id="ad"></div>
    <script>
      const v = document.querySelector('video'), bar = document.querySelector('#bar');
      const length = 10.06, start = ${adBefore};
      const raw = c => c + (c >= start + 1.5 ? length : 0);
      const content = r => r >= start + length ? r - length : r;
      let s = bar.firstElementChild, previous = 0, inside = 0;
      let ours = false, watched = ${watched}, drag = false, last = 0, inAd = false, landing, wrong = 0;
      window.controlled = [];
      // Events, not wrapped methods: the extension calls from an isolated world.
      for (const name of ['play', 'pause']) v.addEventListener(name, () => { if (inAd) controlled.push(name); });
      v.addEventListener('seeking', () => { if (inAd && !ours) controlled.push('seek'); ours = false; });
      function go(c) {
        wrong = 0;
        if (!watched && c >= start && content(v.currentTime) < start) {
          landing = c;
          inAd = true;
          // While playing, the countdown comes late and the scrubber stays.
          if (v.paused) enter(); else setTimeout(enter, 800);
          watched = true;
          s.value = last = c;
          ours = true;
          v.currentTime = start + 0.01;
        } else { s.value = last = c; v.currentTime = raw(c); }
      }
      function enter() {
        watched = true;
        s.remove();
        document.querySelector('#ad').innerHTML = '<div data-testid="countdown">Ad</div>';
        setTimeout(() => { inAd = true; }, 400);
      }
      function leave() {
        inAd = false;
        document.querySelector('#ad').innerHTML = '';
        s = s.cloneNode();
        s.value = last = 0;
        bind();
        setTimeout(() => {
          bar.append(s);
          if (landing === undefined) { wrong = 17; setTimeout(show, 800); } else { const to = landing; landing = undefined; s.value = last = 0; v.currentTime = raw(to); setTimeout(show, 300); }
        }, 100);
      }
      function show() { if (!inAd && !drag && !v.seeking) s.value = last = Math.floor(content(v.currentTime)) + wrong; }
      function bind() {
        s.addEventListener('mousedown', () => { drag = true; });
        s.addEventListener('mouseup', () => { drag = false; go(Number(last)); });
        s.addEventListener('input', () => { last = s.value; });
      }
      bind();
      setInterval(() => {
        const r = v.currentTime;
        if (inAd && r >= start + length) leave();
        else if (!watched && r >= start && r < start + 5) enter();
        else if (watched && !inAd && s.isConnected && previous < start && r >= start && r < start + 0.4) {
          v.currentTime = start + length + 1;
          s.value = last = Math.floor(start);
        }
        if (!v.seeking) previous = r;
        inside = watched && !inAd && s.isConnected && !v.paused && r > start + 1 && r < start + length - 1 ? inside + 1 : 0;
        if (inside === 40) controlled.push('replayed');
      }, 30);
      setInterval(() => { if (s.isConnected && s.value !== '0' || content(v.currentTime) < 2) show(); }, 1000);
      v.addEventListener('timeupdate', () => { if (!wrong && s.isConnected && landing === undefined && (s.value !== '0' || content(v.currentTime) < 2)) show(); });
    </script>`;
}

async function watch(context, body, path = '/watch/playback/vod/test') {
  const page = context.pages()[0];
  await page.route('**/*', route => route.fulfill({contentType: 'text/html', body}));
  await page.goto('https://www.peacocktv.com' + path);
  await page.waitForFunction(() => document.querySelector('video').readyState >= 3);
  const popup = await openPopup(page);
  const opened = context.waitForEvent('page');
  await popup.click('#pair');
  const pair = await opened;
  await popup.close();
  await pair.check('#local');
  return {page, pair};
}

async function connect(host, guest) {
  await host.pair.click('#create');
  await expect(host.pair.locator('#status')).toHaveText('Invitation ready');
  await guest.pair.fill('#input', await host.pair.inputValue('#code'));
  await guest.pair.click('#submit');
  await expect(guest.pair.locator('#status')).toHaveText('Answer ready');
  await host.pair.fill('#input', await guest.pair.inputValue('#code'));
  await host.pair.click('#submit');
}

const synced = (sides, text) => Promise.all(sides.map(side =>
  expect(side.pair.locator('#sync')).toHaveText(text, {timeout: 20000})));
// Content time, independently of the adapter. Both segments use known offsets.
const at = (side, adBefore) => side.page.evaluate(ad => {
  const t = document.querySelector('video').currentTime;
  return {wall: Date.now() / 1000, content: t >= ad + 10.06 ? t - 10.06 : t, paused: document.querySelector('video').paused};
}, adBefore);
async function apart(a, b, adA, adB) {
  const [x, y] = await Promise.all([at(a, adA), at(b, adB)]);
  expect(x.paused).toBe(y.paused);
  return Math.abs(x.content - y.content - (x.paused ? 0 : x.wall - y.wall));
}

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

    // The guest plays with a native control.
    await guest.page.bringToFront();
    await host.page.bringToFront();
    await guest.page.evaluate(() => { void document.querySelector('video').play(); });
    await synced(both, 'In sync · playing');
    await host.page.waitForTimeout(3000);
    expect(await apart(host, guest, 20, never)).toBeLessThan(0.3);

    // Host pauses mid-second: a fractional position must be reached by both.
    await host.page.evaluate(() => document.querySelector('video').pause());
    await synced(both, 'In sync · paused');
    await host.page.waitForTimeout(500);
    expect(await apart(host, guest, 20, never)).toBeLessThan(0.2);

    // Guest seeks backwards over the host's ad, then forwards again.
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
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});

test('the same episode opened through different links still synchronizes', async () => {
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

test('different videos refuse to synchronize', async () => {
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
// A trusted click: the adapter reads the chosen second from it.
async function pick(side, target) {
  const slider = side.page.locator('input');
  const {width, height} = await slider.boundingBox();
  await side.page.bringToFront();
  await slider.click({position: {x: 8 + (width - 16) * target / 80, y: height / 2}});
}

for (const [name, adA, adB] of [['host', 5, 1000], ['guest', 1000, 5], ['both', 5, 5]]) {
  test(`${name} ad break: the other waits, then both resume together`, async () => {
    test.setTimeout(90000);
    await party2(adA, adB, async (host, guest) => {
      await native(host, 'play');
      const sides = [host, guest];
      if (name !== 'both') {
        const [waiting] = name === 'host' ? [guest] : [host];
        await expect(waiting.pair.locator('#sync')).toHaveText(/Waiting for their ad/, {timeout: 20000});
        await expect.poll(() => waiting.page.evaluate(() => document.querySelector('video').paused)).toBe(true);
      } else {
        await expect(host.pair.locator('#sync')).toHaveText(/Ad break/, {timeout: 20000});
        await expect(guest.pair.locator('#sync')).toHaveText(/Ad break/, {timeout: 3000});
      }
      await synced(sides, 'In sync · playing');
      await host.page.waitForTimeout(3000);
      await synced(sides, 'In sync · playing');
      expect(await apart(host, guest, adA, adB)).toBeLessThan(0.3);
      const {content} = await at(host, adA);
      expect(content).toBeGreaterThan(5);
      expect(content).toBeLessThan(14);
      if (name !== 'host') return;
      // Rewind and play over the watched break: skipped, and still together.
      await pick(guest, 2);
      await expect.poll(async () => (await at(host, adA)).content).toBeLessThan(5);
      await expect.poll(async () => (await at(host, adA)).content, {timeout: 20000}).toBeGreaterThan(9);
      await synced(sides, 'In sync · playing');
      expect(await apart(host, guest, adA, adB)).toBeLessThan(0.3);
    });
  });
}

test('seeking over unwatched breaks runs both ads and lands together', async () => {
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

test('pairing during an ad waits for it, then starts by itself', async () => {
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
