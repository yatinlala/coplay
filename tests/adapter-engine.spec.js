import { executablePath } from './browser';
// Runs the real engine as host with the real adapter. A minimal script acts as the
// guest.
import { test, expect } from '@playwright/test';
import { build } from 'vite';
import { setupPlayer } from './peacock-sim.js';
test('the host presses play during a guest seek, and a target is past the end', async ({playwright}) => {
  const [{output}] = await build({logLevel: 'error', configFile: false, publicDir: false, build: {write: false, minify: false,
    lib: {entry: process.env.BUNDLE ?? 'tests/bundle.ts', formats: ['iife'], name: 'coplay'}}});
  const browser = await playwright.chromium.launch({executablePath});
  const page = await browser.newPage();
  await page.route('**/*', r => r.fulfill({contentType: 'text/html', body: '<body></body>'}));
  const run = async (position, play) => {
    await page.goto('https://www.peacocktv.com/watch/playback/vod/test');
    await setupPlayer(page);
    await page.addScriptTag({content: output[0].code + ';window.coplay = coplay;'});
    return page.evaluate(async ([position, play]) => {
      const b = await begin({at: 50}); let receive, seq = 0;
      const say = message => receive(JSON.stringify({version: 1, session: 's', content: location.pathname, ack: 0, message}));
      const link = {session: 's', subscribe: f => { receive = f; return () => { receive = () => {}; }; }, send: t => { const m = JSON.parse(t).message;
        if (m.kind === 'prepare') setTimeout(() => say({kind: 'ready', rev: m.rev}), 100); }};
      const clock = {now: () => performance.now(), after: (ms, f) => { const t = setTimeout(f, ms); return () => clearTimeout(t); }};
      const engine = coplay.synchronize('host', b.player, link, clock);
      say({kind: 'quality', rtt: 20, jitter: 2}); await advance(2000);
      say({kind: 'intent', seq: ++seq, intent: {action: 'seek', position}});
      await advance(40);
      if (play) b.sim.user.play();
      await advance(play ? 16000 : 70000);
      return {...engine.status(), real: b.sim.content()};
    }, [position, play]);
  };
  const a = await run(110.37, true), c = await run(600.4, false);

  await browser.close();
  expect.soft(a.mode).toBe('playing');
  expect(c.mode).toBe('paused');
  expect(c.real).toBeGreaterThanOrEqual(599);
  expect(c.position).toBeCloseTo(c.real, 1);
});
