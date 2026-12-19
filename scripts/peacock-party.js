// Opt-in live test: two windows in the user's existing Chrome, same episode,
// installed extension. Never prints codes, URLs or tab details.
import { chromium } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { seekPeacock } from '../src/adapters/peacock-seek.ts';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const browser = await chromium.connectOverCDP('ws://127.0.0.1:19223/devtools/browser', {
  timeout: 90000, noDefaults: true,
});
const context = browser.contexts()[0];
let panel, tabs = [];
const ask = (tab, request) => panel.evaluate(([tab, request]) => chrome.tabs.sendMessage(tab, request), [tab, request]);

try {
  const pages = context.pages().filter(p => p.url().startsWith('https://www.peacocktv.com/watch/playback/'));
  if (pages.length !== 2) throw new Error(`Expected two Peacock playback tabs, found ${pages.length}`);
  console.log('same video path:', new URL(pages[0].url()).pathname === new URL(pages[1].url()).pathname);

  // The packaged content script's isolated world reveals the extension ID.
  const origins = [];
  for (const page of pages) {
    const cdp = await context.newCDPSession(page);
    cdp.on('Runtime.executionContextCreated', ({context: c}) => {
      if (c.name === 'Finger' && c.origin.startsWith('chrome-extension://')) origins.push(c.origin);
    });
    await cdp.send('Runtime.enable');
    await wait(500);
    await cdp.detach();
  }
  // An older copy may be installed too; it stays idle. Pick the current version.
  const installs = [...new Set(origins)].filter(o => origins.filter(x => x === o).length >= 2);
  if (!installs.length) throw new Error('Finger is not running in both tabs; reload both after installing');

  const read = page => page.evaluate(() => {
    const v = document.querySelector('video#core-video-shaka') ?? document.querySelector('video');
    const ui = () => document.querySelector('input[data-testid="scrubber-bar"]')?.valueAsNumber;
    if (window.__fingerTest?.v !== v) {
      const state = window.__fingerTest = {v, offset: undefined};
      v.addEventListener('seeking', () => {
        const next = v.currentTime - ui();
        if (state.offset === undefined || Math.abs(next - state.offset) >= 1.5) state.offset = next;
      });
    }
    return {
      t: Date.now() / 1000, raw: v.currentTime, offset: window.__fingerTest.offset, ui: ui(),
      paused: v.paused, ready: v.readyState, visible: document.visibilityState,
      ad: document.querySelector('[data-testid="countdown"]')?.checkVisibility() ?? false,
    };
  });
  const rows = [];
  async function record(step) {
    const [a, b] = await Promise.all(pages.map(read));
    const [sa, sb] = tabs.length ? await Promise.all(tabs.map(tab => ask(tab, {action: 'inspect'}))) : [];
    const gap = (a.raw - a.offset) - (b.raw - b.offset) - (a.paused || b.paused ? 0 : a.t - b.t);
    rows.push({step, gapMs: Math.round(gap * 1000), uiA: a.ui, uiB: b.ui, pausedA: a.paused, pausedB: b.paused,
      ready: `${a.ready}/${b.ready}`, seen: `${a.visible}/${b.visible}`, syncA: sa?.sync, syncB: sb?.sync, rtt: sa?.rtt,
      error: [sa?.syncError, sb?.syncError].filter(Boolean).join(' / ')});
    if (a.ad || b.ad) throw new Error('Ad showing; stopped');
    return [a, b];
  }
  async function until(step, check, ms = 15000) {
    const start = Date.now();
    while (true) {
      const states = await Promise.all(tabs.map(tab => ask(tab, {action: 'inspect'})));
      if (check(states)) break;
      const failed = states.find(s => s.phase === 'closed' || s.syncError);
      if (failed || Date.now() - start > ms) {
        await record(`FAILED ${step}`);
        throw new Error(`${step}: ${failed?.error || failed?.syncError || 'timed out'}`);
      }
      await wait(50);
    }
    return Date.now() - start;
  }
  const mode = name => states => states.every(s => s.sync === name);

  try {
    const start = await record('before');
    if (start.some(s => !(s.ui >= 940 && s.ui <= 1080))) throw new Error('Expected both between 15:40 and 18:00');

    const { version } = JSON.parse(await readFile(new URL('../public/manifest.json', import.meta.url), 'utf8'));
    const root = await browser.newBrowserCDPSession();
    for (const origin of installs) {
      const opening = context.waitForEvent('page', p => p.url().startsWith(origin));
      const {targetId} = await root.send('Target.createTarget', {url: `${origin}/pair.html`, newWindow: true, background: true});
      panel = await opening;
      const {windowId} = await root.send('Browser.getWindowForTarget', {targetId});
      await root.send('Browser.setWindowBounds', {windowId, bounds: {windowState: 'minimized'}});
      const installed = await panel.evaluate(() => chrome.runtime.getManifest().version);
      console.log('Finger install:', installed);
      if (installed === version) break;
      await panel.close();
      panel = undefined;
    }
    if (!panel) throw new Error(`Finger ${version} is not running in both tabs`);
    // Only tabs running Finger answer. Tab A/B order matches pages by position.
    const found = await panel.evaluate(async () => {
      const result = [];
      for (const {id} of await chrome.tabs.query({})) {
        try {
          const reply = await chrome.tabs.sendMessage(id, 'status');
          if (reply?.state?.video) result.push({id, raw: reply.state.video.position});
        } catch {}
      }
      return result;
    });
    const order = start.map(s => found.find(f => Math.abs(f.raw - s.raw) < 0.5)?.id);
    if (found.length !== 2 || !order[0] || !order[1] || order[0] === order[1]) {
      throw new Error(`Could not match tabs (${found.length} players); pause at different positions`);
    }
    tabs = order;

    for (const tab of tabs) await ask(tab, {action: 'disconnect'});
    await ask(tabs[0], {action: 'create', text: '', localOnly: true});
    await until('invitation', ([a]) => a.phase === 'offer');
    const offer = (await ask(tabs[0], {action: 'inspect'})).code;
    await ask(tabs[1], {action: 'join', text: offer, localOnly: true});
    await until('answer', ([, b]) => b.phase === 'answer');
    const answer = (await ask(tabs[1], {action: 'inspect'})).code;
    const accepted = await ask(tabs[0], {action: 'accept', text: answer});
    if (accepted.failure) throw new Error(accepted.failure);
    let ms = await until('connect and align', mode('paused'), 30000);
    await record(`aligned (${ms} ms)`);

    const toggle = (page, play) => page.evaluate(play => {
      const v = document.querySelector('video#core-video-shaka') ?? document.querySelector('video');
      if (play) void v.play().catch(() => {}); else v.pause();
    }, play);
    for (const [name, page] of [['A', pages[0]], ['B', pages[1]]]) {
      await toggle(page, true);
      await wait(200);
      ms = await until(`${name} play`, mode('playing'));
      await wait(1000); await record(`${name} play (${ms} ms)`);
      await wait(6000); await record('playing +6 s');
      const target = name === 'A' ? 1000 : 970;
      await page.evaluate(seekPeacock, target);
      await wait(300);
      ms = await until(`${name} seek`, mode('playing'));
      await wait(1000); await record(`${name} seek ${target} (${ms} ms)`);
      await wait(5000); await record('playing +5 s');
      await toggle(page, false);
      await wait(200);
      ms = await until(`${name} pause`, mode('paused'));
      await wait(700); await record(`${name} pause (${ms} ms)`);
    }
  } finally {
    console.table(rows);
  }
} catch (error) {
  console.error('STOPPED:', error.message.split('\n')[0].replace(/\S+:\/\/\S+/g, '<url>'));
  process.exitCode = 1;
} finally {
  for (const tab of tabs) await ask(tab, {action: 'disconnect'}).catch(() => {});
  await panel?.close().catch(() => {});
  await browser.close(); // Disconnects only.
}
