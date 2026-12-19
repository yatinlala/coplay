// The real engine (host) on the real adapter; the guest is a minimal script.
import { test, expect } from '@playwright/test';
import { build } from 'vite';
import { installSim } from './peacock-sim.js';
test('host presses play while a guest seek is in flight; a target past the end', async ({playwright}) => {
  const [{output}] = await build({logLevel: 'error', configFile: false, publicDir: false, build: {write: false, minify: false,
    lib: {entry: process.env.BUNDLE ?? 'tests/bundle.ts', formats: ['iife'], name: 'finger'}}});
  const browser = await playwright.chromium.launch({executablePath: process.env.CHROMIUM});
  const page = await browser.newPage();
  await page.route('**/*', r => r.fulfill({contentType: 'text/html', body: '<body></body>'}));
  const run = async (position, play) => {
    await page.goto('https://www.peacocktv.com/watch/playback/vod/test');
    await page.evaluate(installSim);
    await page.addScriptTag({content: output[0].code + ';window.finger = finger;'});
    return page.evaluate(async ([position, play]) => {
      const b = await begin({at: 50}); let receive, seq = 0;
      const say = message => receive(JSON.stringify({version: 1, session: 's', content: location.pathname, ack: 0, message}));
      const link = {session: 's', subscribe: f => { receive = f; return () => { receive = () => {}; }; }, send: t => { const m = JSON.parse(t).message;
        if (m.kind === 'prepare') setTimeout(() => say({kind: 'ready', rev: m.rev}), 100); }};
      const clock = {now: () => performance.now(), after: (ms, f) => { const t = setTimeout(f, ms); return () => clearTimeout(t); }};
      const engine = finger.synchronize('host', b.player, link, clock);
      say({kind: 'quality', rtt: 20, jitter: 2}); await advance(2000);
      const first = engine.status().mode; let thrown = '';
      try { say({kind: 'intent', seq: ++seq, intent: {action: 'seek', position}}); } catch (e) { thrown = e.message; }
      await advance(40);
      if (play) b.sim.user.play();
      await advance(16000);
      return {first, thrown, ...engine.status(), real: b.sim.content()};
    }, [position, play]);
  };
  const a = await run(110.37, true), c = await run(600.4, false);
  console.log(JSON.stringify([a, c]));
  await browser.close();
  expect.soft(a.mode).toBe('playing');
  expect.soft(c.thrown).toBe('');
});
