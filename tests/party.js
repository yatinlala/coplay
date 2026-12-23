import { expect } from '@playwright/test';
import { openPopup } from './browser';

// Simulates Peacock according to live recordings: the scrubber uses content seconds,
// seeks use whole seconds and are committed on mouseup, and an ad occupies 10.06 s
// of raw time. A seek across an unwatched ad plays the ad first, or leaves it paused
// if the video was paused, and then reaches the target. Afterwards the scrubber
// restarts at 0 and is then 17 s ahead until the next seek. Playback that reaches a
// watched ad skips to just after it. Landing on the edge of a watched ad replays it
// without a countdown, which the extension must never cause.
export function fixture(media, adBefore, watched = true, length_ = 80) {
  return `<style>input{width:600px}</style>
    <video id="core-video-shaka" muted src="data:video/webm;base64,${media}"></video>
    <div id="bar"><input type="range" data-testid="scrubber-bar" min="0" max="${length_}" value="0"></div>
    <div id="ad"></div>
    <script>
      const v = document.querySelector('video'), bar = document.querySelector('#bar');
      const length = 10.06, start = ${adBefore};
      const raw = c => c + (c >= start + 1.5 ? length : 0);
      const content = r => r >= start + length ? r - length : r;
      let s = bar.firstElementChild, previous = 0, inside = 0;
      let ours = false, watched = ${watched}, drag = false, last = 0, inAd = false, landing, wrong = 0;
      window.controlled = [];
      // Observe events instead of wrapping methods, because the extension calls the
      // methods from an isolated world.
      for (const name of ['play', 'pause']) v.addEventListener(name, () => { if (inAd) controlled.push(name); });
      v.addEventListener('seeking', () => { if (inAd && !ours) controlled.push('seek'); ours = false; });
      function go(c) {
        wrong = 0;
        if (!watched && c >= start && content(v.currentTime) < start) {
          landing = c;
          inAd = true;
          // During playback, the countdown appears late and the scrubber keeps its
          // value.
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

export async function watch(context, body, path = '/watch/playback/vod/test', local = true) {
  const page = context.pages()[0];
  await page.route('**/*', route => route.fulfill({contentType: 'text/html', body}));
  await page.goto('https://www.peacocktv.com' + path);
  await page.waitForFunction(() => document.querySelector('video').readyState >= 3);
  const popup = await openPopup(page);
  const opened = context.waitForEvent('page');
  await popup.click('#pair');
  const pair = await opened;
  await popup.close();
  if (local) await pair.check('#local');
  return {page, pair};
}

export async function connect(host, guest) {
  if (await guest.pair.locator('#incoming').isHidden()) await guest.pair.click('#switch');
  await host.pair.click('#create');
  await expect(host.pair.locator('#status')).toHaveText('Invitation ready', {timeout: 16000});
  await guest.pair.fill('#input', await host.pair.inputValue('#code'));
  await guest.pair.click('#submit');
  await expect(guest.pair.locator('#status')).toHaveText('Answer ready', {timeout: 16000});
  await host.pair.fill('#input', await guest.pair.inputValue('#code'));
  await host.pair.click('#submit');
}

export const synced = (sides, text) => Promise.all(sides.map(side =>
  expect(side.pair.locator('#sync')).toHaveText(text, {timeout: 20000})));
// Computes content time independently of the adapter. The offsets of both segments
// are known.
export const at = (side, adBefore) => side.page.evaluate(ad => {
  const t = document.querySelector('video').currentTime;
  return {wall: Date.now() / 1000, content: t >= ad + 10.06 ? t - 10.06 : t, paused: document.querySelector('video').paused};
}, adBefore);
export async function apart(a, b, adA, adB) {
  const [x, y] = await Promise.all([at(a, adA), at(b, adB)]);
  expect(x.paused).toBe(y.paused);
  return Math.abs(x.content - y.content - (x.paused ? 0 : x.wall - y.wall));
}
