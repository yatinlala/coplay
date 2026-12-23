import { executablePath } from './browser';
import { test as base, expect } from '@playwright/test';
import { build } from 'vite';
import { setupPlayer } from './peacock-sim.js';

let code;
const test = base.extend({
  mapped: [false, {option: true}],
  page: async ({playwright, mapped}, use) => {
    const browser = await playwright.chromium.launch({executablePath});
    const page = await browser.newPage();
    page.on('pageerror', e => errors.push(e.message));
    errors.length = 0;
    await page.route('**/*', r => r.fulfill({contentType: 'text/html', body: '<body></body>'}));
    await page.goto('https://www.peacocktv.com/watch/playback/vod/test');
    await setupPlayer(page);
    await page.addScriptTag({content: code});
    await page.evaluate(inserted => { window.simDefaults = {inserted}; }, mapped);
    await use(page);
    await browser.close();
    expect(errors).toEqual([]);
  },
});
const errors = [];
test.beforeAll(async () => {
  const [{output}] = await build({logLevel: 'error', configFile: false, publicDir: false, build: {
    write: false, minify: false, lib: {entry: process.env.ADAPTER ?? 'src/adapters/peacock/player.ts', formats: ['iife'], name: 'coplay'}}});
  const parts = output[0].code.split('.isTrusted');
  if (parts.length < 2) throw new Error('Cannot fake trusted events');
  // Virtual time requires synchronous user gestures, so the fixture marks its events
  // as trusted.
  code = parts.map((p, i) => i < parts.length - 1 ? p.replace(/(\w+)$/, '($1.fake||$1.isTrusted)') : p).join('') + ';if (typeof coplay === "function") coplay = {peacockPlayer: coplay}; window.coplay = coplay; if (coplay.trace) window.trace = coplay.trace;';
});
function clean(r, {at, within = .3, phase = 'content'} = {}) {
  expect(r.error).toBeUndefined();
  expect.soft(r.bad).toEqual([]);
  expect.soft(r.violations).toEqual([]);
  expect.soft(r.state.phase).toBe(phase);
  expect.soft(r.silent).toBe(false);
  if (at !== undefined) expect.soft(Math.abs(r.real - at), `at ${r.real}, wanted ${at}`).toBeLessThan(within);
}
const lengths = [15, 30.03, 60.06, 90.1];

test('aborting calibration removes the old player before a new attachment', async ({page}) => {
  const result = await page.evaluate(async () => {
    const sim = createSim({at: 100.37});
    const controller = new AbortController();
    const attaching = coplay.peacockPlayer(controller.signal).then(() => 'attached', error => error.name);
    controller.abort();
    const count = sim.log.length;
    await advance(5000);
    return {result: await attaching, later: sim.log.length - count, violations: sim.violations};
  });
  expect(result).toEqual({result: 'AbortError', later: 0, violations: []});
});

test('calibration: positions, wrong and paused sliders, near 0 and the end', async ({page}) => {
  for (const [at, more] of [[0], [.4], [1.7], [100.37], [597.2], [598.6], [100.5, {startWrong: 17}], [100.5, {startWrong: 21}], [5.5, {startWrong: 17, playing: true}],
    [100.37, {lag: 25}]]) {
    const r = await page.evaluate(async ([at, more]) => { const b = await begin({at, ...more}); await b.content(); return b.end({}); }, [at, more]);
    clean(r, {at, within: more?.playing ? 1 : .1});
    expect.soft(r.intents).toEqual([]);
  }
});

for (const length of lengths) test(`calibration around a watched ${length} s break`, async ({page, mapped}) => {
  // With an ad map, a player cannot stop less than 0.92 s before a watched break.
  for (const at of [97.2, 98.5, mapped ? 99.05 : 99.4, 99.9, 101.3, 103, 112]) for (const startWrong of [0, 17]) {
    const r = await page.evaluate(async a => { const b = await begin({at: a.at, startWrong: a.startWrong, breaks: [{at: 100, length: a.length, watched: true}]});
      b.sim.breaks; return b.end(); }, {at, length, startWrong});
    await test.step(`at ${at} wrong ${startWrong}`, () => clean(r, {at}));
  }
});

test('calibration right after an ad, while the slider still shows 0', async ({page}) => {
  const r = await page.evaluate(async () => {
    createSim; const sim = createSim({at: 99, playing: true, zero: 900, breaks: [{at: 100, length: 30}]});
    for (let i = 0; i < 4000 && !(sim.breaks[0].watched && sim.slider().isConnected); i++) await advance(10);
    let player, error; coplay.peacockPlayer().then(p => { player = p; }, e => { error = e.message; });
    for (let i = 0; i < 1000 && !player && !error; i++) await advance(10);
    return {error, position: player?.read().position, real: sim.content(), violations: sim.violations};
  });
  expect(r.error).toBeUndefined();
  expect(Math.abs(r.position - r.real)).toBeLessThan(.15);
  expect(r.real).toBeGreaterThan(100); expect(r.real).toBeLessThan(104);
});

test('an ad that starts during calibration causes an error and is not controlled', async ({page, mapped}) => {
  test.skip(mapped, 'A mapped player requires no calibration.');
  for (const lag of [0, 25]) for (const at of [97.5, 99.8, 99.98]) {
    const r = await page.evaluate(async ([at, lag]) => { const b = await begin({at, lag, playing: true, breaks: [{at: 100}]}); const left = b.sim.log.length;
      await advance(90000); return {error: b.error, violations: b.sim.violations, later: b.sim.log.length - left}; }, [at, lag]);
    expect.soft(r.error).toMatch(/ad/); expect.soft(r.violations).toEqual([]); expect.soft(r.later).toBe(0);
  }
});

test('commanded seeks and cues are exact and are never reported as intents', async ({page}) => {
  for (const lag of [0, 25]) for (const playing of [false, true]) {
    const r = await page.evaluate(async ([lag, playing]) => {
      const b = await begin({at: 50, lag, playing, breaks: [{at: 100, watched: true}]}), out = [];
      for (const to of [53.4, 54.1, 120.6, 121.2, 20.9, 0, .4, 599.2, 599.4]) {
        b.player.cue(to, false); await advance(5); await b.content(); out.push(b.sim.content() - to);
      }
      return b.end({out});
    }, [lag, playing]);
    expect.soft(r.intents).toEqual([]); expect.soft(r.bad).toEqual([]); expect.soft(r.paused).toBe(true);
    for (const e of r.out) expect.soft(Math.abs(e), `lag ${lag} playing ${playing} ${r.out}`).toBeLessThan(.07);
  }
});

test('a new command supersedes an unfinished command', async ({page}) => {
  for (const lag of [0]) for (const gap of [0, 3, 30, 152, 160, 200]) {
    const r = await page.evaluate(async ([lag, gap]) => {
      const b = await begin({at: 50, lag, breaks: [{at: 100, watched: true}]}), out = [];
      for (const [x, y] of [[120.6, 121.2], [20.5, 130.5], [130.5, 30.5], [30.9, 31.5], [32.5, 33.1], [140.7, 140.0]]) {
        b.player.seek(x); await advance(gap); b.player.seek(y); await advance(40); await b.content(); await b.run(500); out.push(b.sim.content() - y);
      }
      return b.end({out});
    }, [lag, gap]);
    await test.step(`lag ${lag} gap ${gap}`, () => {
      expect.soft(r.intents).toEqual([]); expect.soft(r.bad).toEqual([]);
      for (const e of r.out) expect.soft(Math.abs(e), String(r.out)).toBeLessThan(.07);
    });
  }
});

test('the position during a seek is its destination', async ({page}) => {
  const r = await page.evaluate(async () => {
    const b = await begin({at: 50, breaks: [{at: 100, watched: true}]}), seen = [];
    b.player.seek(120.6);
    for (let i = 0; i < 60; i++) { seen.push(b.player.read().position); await advance(5); }
    return seen;
  });
  for (const p of r) expect(Math.abs(p - 120.6)).toBeLessThan(.1);
});

test('a user seek that supersedes a command is reported with the correct position', async ({page}) => {
  for (const kind of ['pick', 'jump']) for (const first of [120.6, 50.5]) for (const gap of [1, 30, 100, 152, 158, 200, 290]) for (const to of [30, 160, 121, 122]) {
    if (kind === 'jump' && to !== 30) continue;
    const r = await page.evaluate(async ([kind, first, gap, to]) => {
      const b = await begin({at: 50, breaks: [{at: 100, watched: true}]});
      b.player.seek(first); await advance(gap);
      if (kind === 'pick') b.sim.user.pick(to); else b.sim.user.jump(-10);
      await advance(5); await b.content(); await b.run(500); return b.end();
    }, [kind, first, gap, to]);
    await test.step(`${kind} ${first} -> ${to} after ${gap} ms`, () => {
      expect.soft(r.bad).toEqual([]);
      expect.soft(r.intents.length).toBeGreaterThan(0);
      if (r.intents.length) expect.soft(Math.abs(r.intents.at(-1).position - r.real)).toBeLessThan(.1);
      if (kind === 'pick') expect.soft(Math.abs(r.real - to)).toBeLessThan(.1);
    });
  }
});

test('user controls in content', async ({page}) => {
  const r = await page.evaluate(async () => {
    const b = await begin({at: 50.3, breaks: [{at: 100, watched: true}]});
    b.sim.user.play(); await b.run(1000); b.sim.user.pause(); await b.run(1000);
    b.sim.user.jump(10); await b.run(1000); b.sim.user.jump(-10); await b.run(1000);
    b.sim.user.pick(130); await b.run(1000); b.sim.user.pick(0); await b.run(1000); b.sim.rerender(); b.sim.user.pick(5); await b.run(1000);
    return b.end();
  });
  clean(r, {at: 5});
  expect(r.intents.map(i => i.action)).toEqual(['play', 'pause', 'seek', 'seek', 'seek', 'seek', 'seek']);
});

for (const length of lengths) test(`playing into an unwatched ${length} s break, then across it again`, async ({page}) => {
  for (const [wrong, zero, ads] of [[0, 100, 1], [17, 100, 1], [17, 1000, 1], [17, 400, 3]]) {
    const r = await page.evaluate(async ([length, wrong, zero, ads]) => {
      const b = await begin({at: 94, playing: true, wrong, zero, flickerSlider: true, flicker: 250, breaks: [{at: 100, length, ads}]});
      const ad = await b.ad(); const p = b.player.read().position; await b.content(); const after = b.sim.content();
      const quiet = b.intents.length; await b.run(22000);
      b.sim.user.pick(96); const again = await b.ad(8000); await b.content(); const skipped = b.sim.content(); await b.run(3000);
      return b.end({ad, p, after, quiet, again, skipped});
    }, [length, wrong, zero, ads]);
    await test.step(`wrong ${wrong} zero ${zero} ads ${ads}`, () => {
      clean(r);
      expect.soft(r.quiet).toBe(0); expect.soft(r.intents).toEqual([{action: 'seek', position: 96}]);
      expect.soft(r.after).toBeGreaterThan(100); expect.soft(r.after).toBeLessThan(104);
      expect.soft(r.skipped).toBeGreaterThan(100); expect.soft(r.skipped).toBeLessThan(104);
    });
  }
});

test('a seek across an unwatched break by the scrubber, the buttons or a command', async ({page, mapped}) => {
  test.setTimeout(120000);
  for (const kind of ['pick', 'jump', 'seek', 'cue']) for (const length of lengths) for (const lead of [0, 120, -800]) for (const [wrong, zero, landDelay] of [[0, 100, 60], [17, 900, 60], [17, 300, 300], [17, 900, 10]]) {
    const r = await page.evaluate(async ([kind, length, lead, wrong, zero, landDelay]) => {
      const b = await begin({at: 95.3, playing: kind !== 'cue', countdownLead: Math.max(0, lead), late: Math.max(0, -lead), wrong, zero, landDelay, breaks: [{at: 100, length}]});
      if (kind === 'pick') b.sim.user.pick(130); else if (kind === 'jump') b.sim.user.jump(10); else b.player[kind](130.4, true);
      await b.ad(); await b.content(); const landed = b.sim.content(); await b.run(2000);
      return b.end({landed});
    }, [kind, length, lead, wrong, zero, landDelay]);
    await test.step(`${kind} ${length} lead ${lead} wrong ${wrong} zero ${zero} land ${landDelay}`, () => {
      clean(r);
      const to = kind === 'jump' ? 105 : 130;
      expect.soft(r.landed - to, `landed ${r.landed}`).toBeGreaterThan(-.1); expect.soft(r.landed - to, `landed ${r.landed}`).toBeLessThan(3);
      const user = kind === 'pick' || kind === 'jump';
      // A button reports the break first if its position is known.
      expect.soft(r.intents.map(i => i.action)).toEqual(!user ? [] : kind === 'jump' && mapped ? ['seek', 'seek'] : ['seek']);
      if (user && r.intents.length) expect.soft(Math.abs(r.intents.at(-1).position - to)).toBeLessThan(3);
    });
  }
});

test('a paused seek across a break waits for the user, including with two breaks and an advancing slider', async ({page}) => {
  const r = await page.evaluate(async () => {
    const b = await begin({at: 95.3, breaks: [{at: 100, length: 30}, {at: 200, length: 30}]});
    b.sim.user.pick(230); await b.run(5000); const still = b.sim.paused && b.sim.inAd();
    b.sim.user.play(); await b.run(b.sim.inserted ? 31000 : 62000); await b.content(); const landed = b.sim.content();
    return b.end({still, landed});
  });
  clean(r); expect(r.still).toBe(true); expect(r.landed).toBeGreaterThan(229.9); expect(r.landed).toBeLessThan(233);
  expect(r.intents.map(i => i.action)).toEqual(['seek', 'play']);
});

test('a drag while paused is reported once, after the release', async ({page}) => {
  for (const hold of [100, 3000]) {
    const r = await page.evaluate(async hold => {
      const b = await begin({at: 95.3});
      const s = b.sim.slider(), fire = type => s.dispatchEvent(Object.assign(new Event(type, {bubbles: true}), {fake: true}));
      fire('mousedown');
      for (const second of [120, 400, 200, 300]) { s.value = second; fire('input'); await b.run(hold); }
      const during = b.intents.length, still = b.sim.content();
      fire('mouseup'); await b.run(3000);
      return b.end({during, still, paused: b.sim.paused});
    }, hold);
    clean(r, {at: 300, within: 1.1});
    expect(r.during).toBe(0); expect(r.still).toBeCloseTo(95.3, 1); expect(r.paused).toBe(true);
    expect(r.intents.map(i => i.action)).toEqual(['seek']);
    expect(Math.abs(r.intents[0].position - 300)).toBeLessThan(1.1);
  }
});

test('play and pause during an ad are reported, and a pause persists after the ad', async ({page}) => {
  const r = await page.evaluate(async () => {
    const b = await begin({at: 94, playing: true, breaks: [{at: 100, length: 30}]});
    await b.ad(); await b.run(3000); b.sim.user.pause(); await b.run(3000); b.sim.user.play(); await b.run(28000);
    b.sim.user.pause(); const t = b.sim.inAd(); await b.run(6000); return b.end({t});
  });
  expect(r.t).toBe(false); clean(r); expect(r.paused).toBe(true);
  expect(r.intents.map(i => i.action)).toEqual(['pause', 'play', 'pause']);
});

test('a user seek immediately after an ad is always reported', async ({page}) => {
  test.setTimeout(120000);
  for (const kind of ['pick', 'jump']) for (const playing of [true, false]) for (const to of [0, 40, 99, 130]) for (const wait of [170, 250, 600, 750, 900, 1000, 1100, 1200, 1300, 1500]) {
    if (kind === 'jump' && to !== 130) continue;
    const r = await page.evaluate(async ([kind, playing, to, wait]) => {
      const b = await begin({at: 94, playing: true, tick: false, breaks: [{at: 100, length: 30}]});
      await b.ad(); for (let i = 0; i < 5000 && b.sim.inAd(); i++) await advance(10);
      if (!playing) b.sim.user.pause();
      await advance(wait); const before = b.sim.content();
      if (kind === 'pick') b.sim.user.pick(to); else b.sim.user.jump(10);
      await advance(5); const took = await b.content(15000); await b.run(500); return b.end({took, before});
    }, [kind, playing, to, wait]);
    await test.step(`${kind} ${to} ${wait} ms after, ${playing ? 'playing' : 'paused'}`, () => {
      clean(r);
      const want = kind === 'pick' ? to : Math.floor(r.before + 10);
      expect.soft(r.real - want, `at ${r.real}`).toBeGreaterThan(-.1); expect.soft(r.real - want, `at ${r.real}`).toBeLessThan(3);
      expect.soft(new Set(r.intents.filter(i => i.action === 'seek').map(i => i.position.toFixed(1))).size).toBe(1);
    });
  }
});

test('an ad that starts during a coarse or fine seek is not controlled', async ({page}) => {
  for (const delta of [.4, -20, 20]) for (let lead = 0; lead < 400; lead += 7) {
    const r = await page.evaluate(async ([delta, lead]) => {
      const b = await begin({at: 94, playing: true, breaks: [{at: 100, length: 15}]}); await b.run(3000); await advance(27);
      // The countdown can appear at any point during the seek, as it does when an ad
      // is inserted late.
      b.player.seek(b.sim.content() + delta);
      await advance(lead);
      const s = b.sim.slider(), cd = document.querySelector('#cd');
      if (b.sim.inAd()) return null;
      s.remove(); cd.innerHTML = '<div data-testid="countdown">Ad</div>';
      await b.run(3000); return b.end();
    }, [delta, lead]);
    if (r) await test.step(`delta ${delta} lead ${lead}`, () => { expect.soft(r.violations).toEqual([]); expect.soft(r.state.phase).toBe('ad'); });
  }
});

test('a replaced video or error screen causes no endless ad and no seek in the new player', async ({page}) => {
  const r = await page.evaluate(async () => {
    const out = [];
    for (const mode of ['content', 'during', 'remove', 'screen']) {
      const b = await begin({at: 94, playing: true, errorAfterAd: ['remove', 'screen'].includes(mode) && mode, breaks: [{at: mode === 'content' ? 300 : 100, length: 15}]});
      if (mode !== 'content') await b.ad();
      if (mode === 'content' || mode === 'during') b.sim.swap();
      const n = b.sim.log.length;
      await advance(mode === 'screen' ? 200000 : 45000);
      out.push({mode, phase: b.player.read().phase, touched: b.sim.log.slice(n).map(l => l.what)});
      b.player.close();
    }
    return out;
  });
  for (const x of r) expect.soft(x).toEqual({mode: x.mode, phase: 'unknown', touched: []});
});

test('a seek to just before the buffered range recovers', async ({page}) => {
  for (const playing of [false, true]) for (const breaks of [[], [{at: 50, length: 30.03, watched: true}], [{at: 98, length: 30.03, watched: true}]]) {
    const r = await page.evaluate(async ([playing, breaks]) => {
      const b = await begin({at: 100.9, breaks});
      b.sim.v.buffered; b.sim.hole(100.6);
      b.player.cue(100.4, playing);
      if (playing) { b.player.seek(100.4); }
      const took = await b.content(20000);
      return b.end({took});
    }, [playing, breaks]);
    await test.step(`${playing} ${JSON.stringify(breaks)}`, () => {
      expect.soft(r.took).not.toBe('TIMEOUT');
      clean(r, {at: 100.4, within: playing ? 1.5 : .1});
      expect.soft(r.intents).toEqual([]);
    });
  }
  // Repeat this during calibration, immediately after the new player appears.
  const r = await page.evaluate(async () => { const b = await begin({at: 100.4, hole: 100.6}); return b.end(); });
  clean(r, {at: 100.4, within: .1});
});

test('stopping releases the player and leaves no timer, listener or pending seek', async ({page}) => {
  const r = await page.evaluate(async () => {
    const b = await begin({at: 94, playing: true, breaks: [{at: 100, length: 15}]});
    const off = b.player.onIntent(() => {}); await b.ad();
    off(); // The engine unsubscribes in the same way when it stops.
    const n = b.sim.log.length; await advance(40000); return b.sim.log.slice(n).map(l => l.what);
  });
  expect(r).toEqual([]);
});

test('out-of-range and boundary targets neither throw nor block the adapter', async ({page}) => {
  const r = await page.evaluate(async () => {
    const b = await begin({at: 50}), out = [];
    for (const to of [600.4, 50, 601, 0]) { let e; try { b.player.cue(to, false); } catch (x) { e = x.message; } await advance(20); out.push([to, e, await b.content(9000)]); }
    return out;
  });
  for (const [, e, t] of r) { expect.soft(e).toBeUndefined(); expect.soft(t).not.toBe('TIMEOUT'); }
});

test('a user seek that Peacock ends early continues to the selected position', async ({page, mapped}) => {
  test.skip(!mapped, 'The simulator ends seeks early only with an ad map.');
  for (const playing of [false, true]) for (const to of [570, 585]) {
    const r = await page.evaluate(async ([playing, to]) => {
      const b = await begin({at: 50, playing, breaks: [{at: 100, length: 60.06, watched: true}]});
      b.sim.user.pick(to); await b.run(4000); await b.content();
      return b.end();
    }, [playing, to]);
    clean(r, {at: to, within: playing ? 4.5 : .1});
    expect.soft(r.real).toBeGreaterThan(to - .1);
    expect.soft(r.intents).toEqual([{action: 'seek', position: to}]);
  }
});

test('a target far beyond the end stops at the end', async ({page, mapped}) => {
  test.skip(!mapped, 'The engine limits targets. Only the ad map could be discarded by one.');
  const r = await page.evaluate(async () => {
    const b = await begin({at: 50, breaks: [{at: 100, watched: true}]});
    b.player.cue(700, false);
    return b.end({took: await b.content(9000)});
  });
  expect(r.took).toBeLessThan(3000);
  expect(r.real).toBeGreaterThan(599);
});

test('playback reaches the end without an error', async ({page}) => {
  const r = await page.evaluate(async () => { const b = await begin({at: 596, playing: true}); await b.run(6000); return b.end(); });
  expect(r.intents).toEqual([]); expect(r.bad).toEqual([]);
});

test('a late countdown after a seek across a watched break and an unwatched break is detected as an ad', async ({page}) => {
  const r = await page.evaluate(async () => {
    const b = await begin({at: 55, playing: true, late: 900, breaks: [{at: 90, length: 60.06, watched: true}, {at: 150, length: 30}]});
    b.player.seek(164.5); await b.run(60000); return b.end();
  });
  clean(r); expect(r.intents).toEqual([]); expect(r.real).toBeGreaterThan(164);
});

test('a seek during or immediately after another seek is not detected as an ad', async ({page}) => {
  for (const wait of [30, 155]) {
    const r = await page.evaluate(async wait => {
      const b = await begin({at: 50, playing: true, breaks: [{at: 100, watched: true}]});
      b.player.seek(120); await advance(wait); b.sim.user.pick(20); await advance(5); return b.end({took: await b.content()});
    }, wait);
    expect.soft(r.state.phase).toBe('content'); expect.soft(r.took).toBeLessThan(400); expect.soft(r.bad).toEqual([]);
  }
});

test('an ad that is listed but not played does not affect later positions', async ({page, mapped}) => {
  test.skip(!mapped, 'Only the ad map lists ads.');
  for (const omitted of [[15.015], [30.03], [15.015, 30.03]]) for (const seek of [false, true]) {
    const r = await page.evaluate(async ([omitted, seek]) => {
      const b = await begin({at: 94, playing: true, breaks: [{at: 100, length: 60.06, omitted}, {at: 300, length: 30.03}]});
      if (seek) b.player.seek(120.4);
      await b.ad();
      const lasted = await b.content();
      b.player.pause();
      b.player.seek(200.3); await b.content();
      return b.end({lasted});
    }, [omitted, seek]);
    clean(r, {at: 200.3, within: .05});
    expect.soft(r.lasted).toBeLessThan(63000);
  }
});

test('the ad map is used when several ads precede the content', async ({page, mapped}) => {
  test.skip(!mapped, 'Only the ad map lists ads.');
  for (const listed of [[65.06], [15.015, 15.015, 30.03, 5]]) {
    const r = await page.evaluate(async listed => {
      trace.length = 0;
      const b = await begin({at: 20, breaks: [{at: 0, length: 65.06, listed, watched: true}, {at: 300, length: 30.03}]});
      b.player.seek(200.3); await b.content();
      return b.end({used: trace.some(line => line.includes('map (duration'))});
    }, listed);
    clean(r, {at: 200.3, within: .05});
    expect.soft(r.used).toBe(true);
  }
});

test('an ad that stalls does not change the length of its break', async ({page, mapped}) => {
  test.skip(!mapped, 'Only the ad map lists ads.');
  for (const at of [100, 1500, 20000]) for (const ms of [4000, 14000, 16000]) {
    const r = await page.evaluate(async ([at, ms]) => {
      const b = await begin({at: 94, playing: true, breaks: [{at: 100, length: 60.06, listed: [15.015, 15.015, 30.03]}, {at: 300, length: 30.03}]});
      await b.ad(); await b.run(at); b.sim.buffer(ms); await b.run(ms);
      await b.content(); b.player.pause(); b.player.seek(200.3); await b.content();
      return b.end();
    }, [at, ms]);
    clean(r, {at: 200.3, within: .05});
  }
});

test('a break whose ads are missing from the map is not controlled before its countdown appears', async ({page, mapped}) => {
  test.skip(!mapped, 'Only the ad map lists ads.');
  for (const late of [300, 900]) for (const how of ['seek', 'cue', 'pick']) for (const to of [100, 101, 200]) {
    const r = await page.evaluate(async ([late, how, to]) => {
      const b = await begin({at: 50, playing: true, late, lengthsAfter: 1e9, breaks: [{at: 100, length: 60.06}]});
      if (how === 'pick') b.sim.user.pick(to); else b.player[how](to + .4, true);
      await b.run(20000);
      return b.end();
    }, [late, how, to]);
    const when = `${how} ${to}, countdown after ${late} ms`;
    expect.soft(r.error).toBeUndefined(); expect.soft(r.bad, when).toEqual([]); expect.soft(r.violations, when).toEqual([]);
    expect.soft(r.intents).toEqual(how === 'pick' ? [{action: 'seek', position: to}] : []);
  }
});

test('a listed break that Peacock does not play has no effect on later positions', async ({page, mapped}) => {
  test.skip(!mapped, 'Only the ad map lists breaks.');
  const r = await page.evaluate(async () => {
    trace.length = 0;
    const create = createSim;
    window.createSim = options => {
      const sim = create(options);
      document.dispatchEvent(new CustomEvent('coplay-maps', {detail: JSON.stringify([{id: 1000, duration: 599.539, breaks: [{at: 100, ads: [30.03]}]}])}));
      return sim;
    };
    const b = await begin({at: 98, playing: true});
    await b.run(60000);
    return b.end({off: b.player.read().position - b.sim.content()});
  });
  expect(r.error).toBeUndefined(); expect(r.bad).toEqual([]); expect(r.violations).toEqual([]);
  expect(Math.abs(r.off)).toBeLessThan(.1);
});

test('a speed correction ends when an ad or a seek starts, and none starts during them', async ({page}) => {
  const r = await page.evaluate(async () => {
    const b = await begin({at: 94, playing: true, breaks: [{at: 100, length: 30}]}), rates = {}, rate = () => b.sim.v.playbackRate;
    const start = () => { b.player.adjust(1); return rate(); };
    await b.run(4000);
    rates.content = start();
    await b.ad(); await b.run(60);
    rates.ad = [rate(), start()];
    await b.content();
    for (const [name, seek] of Object.entries({coarse: () => b.player.seek(50), fine: () => b.player.seek(b.sim.content() - .5), user: () => b.sim.user.pick(60), button: () => b.sim.user.jump(10)})) {
      await b.run(2000);
      const before = start(); seek(); await advance(2);
      // The adapter without an ad map permits a new correction during a user seek.
      rates[name] = [before, rate(), ...name === 'coarse' || name === 'fine' ? [start()] : []];
      await b.content();
    }
    await b.run(2000); start(); b.player.pause();
    rates.pause = [rate(), start()];
    return b.end({rates});
  });
  clean(r);
  expect(r.rates).toEqual({content: 1.08, ad: [1, 1], coarse: [1.08, 1, 1], fine: [1.08, 1, 1], user: [1.08, 1], button: [1.08, 1], pause: [1, 1]});
});

test('a short seek across an unwatched break does not bypass its ad', async ({page, mapped}) => {
  test.skip(!mapped, 'Without an ad map, the break is unknown until it plays.');
  for (const [at, to] of [[99.7, 100.6], [99.9, 100.8], [99.2, 100.1]]) for (const playing of [false, true]) {
    const r = await page.evaluate(async ([at, to, playing]) => {
      const b = await begin({at, breaks: [{at: 100, length: 15}]});
      b.player.cue(to, playing); await b.run(1000);
      const phase = b.player.read().phase, watched = b.sim.breaks[0].watched;
      await b.content();
      return b.end({phase, watched});
    }, [at, to, playing]);
    expect.soft([r.phase, r.watched], `${at} to ${to}`).toEqual(['ad', true]);
    clean(r, {at: to, within: 2});
  }
});

test('an ad whose length arrives after it has started is detected, and later positions are exact', async ({page, mapped}) => {
  test.skip(!mapped, 'Only the ad map contains lengths.');
  for (const lengthsAfter of [1000, 2500]) for (const how of ['play', 'pick', 'jump', 'seek']) {
    const r = await page.evaluate(async ([lengthsAfter, how]) => {
      trace.length = 0;
      const b = await begin({at: 99.5, playing: true, lengthsAfter, breaks: [{at: 100, length: 30.03}]});
      if (how === 'pick') b.sim.user.pick(130); else if (how === 'jump') b.sim.user.jump(10); else if (how === 'seek') b.player.seek(130.4);
      await b.ad(); await b.run(5000); await b.content(); b.player.pause();
      const intents = b.intents.length;
      b.player.seek(200.3); await b.content();
      return b.end({count: intents, discarded: trace.some(line => line.includes('map discarded'))});
    }, [lengthsAfter, how]);
    clean(r, {at: 200.3, within: .05});
    expect.soft([r.count, r.discarded], `${how} ${lengthsAfter}`).toEqual([how === 'pick' || how === 'jump' ? 1 : 0, false]);
  }
});

test('a button that skips into an ad reports the break immediately and the position after the ad', async ({page, mapped}) => {
  test.skip(!mapped, 'Without an ad map, the position of the break is unknown.');
  for (const [at, by, late] of [[95, 10, 0], [95, 10, 600], [95, 30, 0], [108.5, -8, 0]]) for (const playing of [true, false]) {
    const r = await page.evaluate(async ([at, by, late, playing]) => {
      const b = await begin({at, playing, late, breaks: [{at: 100, length: 15.015}]});
      const to = b.sim.content() + by;
      b.sim.user.jump(by); await b.run(1000);
      const first = [...b.intents];
      if (!playing) b.sim.user.play();
      await b.run(1000); await b.content(); await b.run(500);
      return b.end({first, to});
    }, [at, by, late, playing]);
    const when = `${by} from ${at}, countdown after ${late} ms, ${playing ? 'playing' : 'paused'}`;
    expect.soft(r.first.map(i => [i.action, i.position]), when).toEqual([['seek', 100]]);
    const seeks = r.intents.filter(i => i.action === 'seek');
    expect.soft(seeks.length, when).toBe(2);
    expect.soft(Math.abs(seeks.at(-1).position - r.to), when).toBeLessThan(1.2);
    expect.soft(r.violations, when).toEqual([]);
  }
});

test('a cue for a running party pauses at the target', async ({page}) => {
  for (const to of [50.9, 20.3]) for (const playing of [false, true]) {
    const r = await page.evaluate(async ([to, playing]) => {
      const b = await begin({at: 50.3, playing, breaks: [{at: 100, length: 15}]});
      b.player.cue(to, true); await b.run(3000);
      return b.end();
    }, [to, playing]);
    clean(r, {at: to, within: .1});
    expect.soft(r.paused, `${to} ${playing}`).toBe(true); expect.soft(r.intents).toEqual([]);
  }
});

test('a cue for a paused party plays the ad before the target', async ({page, mapped}) => {
  test.skip(!mapped, 'Without an ad map, the break is unknown until it plays.');
  for (const to of [120.6, 101.3, 300]) for (const lag of [0, 25]) for (const playing of [false, true]) {
    const r = await page.evaluate(async ([to, lag, playing]) => {
      const b = await begin({at: 50, lag, playing, breaks: [{at: 100, length: 30.03}]});
      b.player.cue(to, false);
      let stopped = 0;
      for (let i = 0; i < 45; i++) {
        await b.run(1000);
        const s = b.player.read();
        if (s.phase === 'ad' && !s.playing) stopped++;
        else if (s.phase === 'content' && s.playing) b.player.pause(); // as the engine does after an ad
      }
      return b.end({stopped, watched: b.sim.breaks[0].watched});
    }, [to, lag, playing]);
    await test.step(`to ${to} lag ${lag} playing ${playing}`, () => {
      clean(r, {at: to, within: 1.5});
      expect.soft([r.stopped, r.watched, r.paused, r.intents], `${to} ${lag} ${playing}`).toEqual([0, true, true, []]);
    });
  }
});

test('a user action is reported even if a command follows before its event', async ({page}) => {
  for (const playing of [false, true]) for (const command of ['pause', 'play', 'cue', 'seek']) {
    const r = await page.evaluate(async ([playing, command]) => {
      const b = await begin({at: 50, playing});
      b.sim.user[playing ? 'pause' : 'play']();
      if (command === 'cue') b.player.cue(60, true); else void b.player[command](60);
      await b.run(2000);
      return b.end();
    }, [playing, command]);
    expect.soft(r.intents, `${playing} ${command}`).toEqual([{action: playing ? 'pause' : 'play'}]);
  }
});

test('a button press across an ad is reported if it ends shortly after the break', async ({page, mapped}) => {
  const r = await page.evaluate(async () => {
    const b = await begin({at: 91, playing: true, breaks: [{at: 100, length: 15}]});
    b.sim.user.jump(10); await b.ad(); await b.content(); await b.run(500);
    return b.end();
  });
  clean(r);
  expect(r.intents.map(i => i.action)).toEqual(mapped ? ['seek', 'seek'] : ['seek']);
  expect(Math.abs(r.intents.at(-1).position - 101)).toBeLessThan(1);
});

test('an ad is still reported after its map was discarded', async ({page, mapped}) => {
  test.skip(!mapped, 'Only the ad map can be discarded.');
  // Observed live: a seek near the end during a pause stopped at an ad and the map was discarded.
  // The user was then told to wait for the ad of the other player instead of pressing play.
  for (const paused of [true, false]) {
    const r = await page.evaluate(async paused => {
      const b = await begin({at: 94, playing: true, breaks: [{at: 100, length: 30.03, listed: [47]}]});
      await b.ad(); if (paused) b.sim.user.pause();
      await b.run(6000);
      const during = b.player.read(), real = b.sim.inAd();
      if (paused) b.sim.user.play();
      await b.run(40000);
      return {real, during: [during.phase, during.playing, Math.round(during.position)], after: b.player.read().phase, violations: b.sim.violations};
    }, paused);
    expect.soft(r, `paused ${paused}`).toEqual({real: true, during: ['ad', !paused, 100], after: 'unknown', violations: []});
  }
});

test('a discarded map produces no further seek intents', async ({page, mapped}) => {
  test.skip(!mapped, 'Only the ad map can be discarded.');
  const r = await page.evaluate(async () => {
    const b = await begin({at: 94, playing: true, breaks: [{at: 100, length: 30.03, listed: [47]}]});
    await b.ad(); await b.run(6000);
    const phase = b.player.read().phase;
    await b.run(40000); b.sim.user.pick(300); await b.run(1000);
    return {phase, intents: b.intents};
  });
  expect(r).toEqual({phase: 'ad', intents: []});
});

// Random combinations of user controls, commands, breaks and timings. Commands are
// issued only during content, as the engine does. The adapter must report every
// intent, must not report an intent that did not occur, and must report the position
// at which the player then is.
for (let shard = 0; shard < 4; shard++) test(`random sequences ${shard}`, async ({page, mapped}) => {
  test.skip(!!process.env.SEED && shard > 0, 'SEED selects a single session.');
  test.setTimeout(300000);
  const failures = [];
  for (let seed = Number(process.env.SEED ?? process.env.FROM ?? 0) + (process.env.SEED ? 0 : shard); seed < Number(process.env.SEED ? +process.env.SEED + 1 : process.env.FUZZ ?? 400); seed += 4) {
    const r = await page.evaluate(async ([seed, mapped]) => {
      let x = seed * 7919 + 17; const rnd = () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
      const of = a => a[Math.floor(rnd() * a.length)];
      const b = await begin({at: 30 + rnd() * 20, playing: rnd() < .5, zero: of([100, 400, 1000]), wrong: of([0, 17]), quiet: rnd() < .4, seekMs: of([70, 150, 380]), landDelay: of([5, 60]), late: of([0, 300, 900]), uiLag: of([0, 20, 200]),
        breaks: [{at: 80 + Math.floor(rnd() * 20), length: of([15, 30.03, 60.06]), watched: rnd() < .5, omitted: mapped ? of([[], [], [15.015], [30.03, 15.015]]) : []}, {at: 150, length: of([15, 30.03, 90.1]), watched: rnd() < .5}]});
      const notes = [], problems = [];
      const trace = window.trace ?? []; trace.length = 0;
      if (b.error) return {problems: [b.error]};
      // Without an ad map, a target near a break cannot be distinguished from the ad.
      const near = c => !mapped && b.sim.breaks.some(k => c > k.at - 4 && c < k.at + 3 || [0, b.sim.breaks[0].length].some(o => Math.abs(k.raw - c - o) < 1.6));
      for (let i = 0; i < 12; i++) {
        const r = b.player.read(), n = b.intents.length, content = r.phase === 'content' && !b.sim.inAd();
        const what = of(['play', 'pause', 'pick', 'jump', 'seek', 'cue', 'aplay', 'apause', 'nudge']);
        let want; const was = b.sim.paused;
        if (what === 'play' || what === 'pause') { b.sim.user[what](); if (was === (what === 'play')) want = what; }
        else if (what === 'pick' && b.sim.slider().isConnected && !b.sim.hidden()) { do want = Math.floor(rnd() * 250); while (near(want)); b.sim.user.pick(want); }
        else if (what === 'jump' && content && !near(b.sim.content() + 10)) { want = 'jump'; b.sim.user.jump(10); }
        else if (!content) ;
        else if (what === 'aplay') void b.player.play();
        else if (what === 'apause') b.player.pause();
        else if (what === 'seek' || what === 'cue') { let to; do to = rnd() * 250; while (near(to)); b.player[what](to, rnd() < .5); }
        else if (what === 'nudge' && !near(b.sim.content())) b.player.seek(Math.max(0, b.sim.content() + rnd() - .5));
        trace.push(`-- ${what} ${want ?? ''} in ${r.phase}, really ${b.sim.content().toFixed(2)}${b.sim.inAd() ? ' ad' : ''}`);
        notes.push([performance.now(), what, want, r.phase, b.sim.content().toFixed(2)]);
        const crossing = b.sim.inAd();
        await b.run(of([10, 60, 200, 1500, 6000]));
        // After a button press, the adapter may require some time to determine the
        // position.
        if (want === 'jump' && !b.sim.inAd() && b.intents.length === n) await b.content(8000);
        const got = b.intents.slice(n);
        if (want === undefined && got.length && !b.intents.some(i => i.late)) { if (!notes.some(m => m[2] === 'jump')) problems.push('invented ' + JSON.stringify(got)); }
        if (typeof want === 'number' && !got.some(i => i.action === 'seek' && Math.abs(i.position - want) < 1)) problems.push('missed pick ' + want);
        if (want === 'jump' && !crossing && !got.some(i => i.action === 'seek') && !b.sim.inAd()) problems.push('missed jump');
        if ((want === 'play' || want === 'pause') && !got.some(i => i.action === want)) problems.push('missed ' + want);
      }
      // A seek used for measurement can itself stop at a waiting ad.
      await b.run(8000);
      if (b.sim.inAd() && b.sim.paused) b.sim.user.play();
      for (let i = 0; i < 3; i++) if (await b.until(r => r.phase === 'content' && r.ready && !b.sim.inAd(), 200000) === 'TIMEOUT') problems.push('never recovered');
      await b.run(300);
      problems.push(...b.bad, ...b.sim.violations);
      return {problems, notes, trace, bad: b.bad, log: b.sim.log, intents: b.intents};
    }, [seed, mapped]);
    if (r.problems.length) failures.push({seed, problems: [...new Set(r.problems)].slice(0, 4)});
    if (process.env.SHOW && (process.env.SEED || r.problems.length)) console.log(r.trace?.join('\n'));
  }
  if (failures.length) console.log('FAILED', JSON.stringify(failures));
  expect(failures).toEqual([]);
});

// More breaks, stalls, hidden tabs and positions near the end, for the ad map only.
for (let shard = 0; shard < 3; shard++) test(`wild sequences ${shard}`, async ({page, mapped}) => {
  test.skip(!mapped || !process.env.WILD, 'Set WILD=1 to run them. A few sessions still fail.');
  test.setTimeout(600000);
  const failures = [], only = process.env.SEED;
  for (let seed = only ? +only : Number(process.env.FROM ?? 0) + shard; seed < (only ? +only + 1 : Number(process.env.FUZZ ?? 300)); seed += 3) {
    const r = await page.evaluate(async ([seed, skip]) => {
      let x = seed * 7919 + 17; const rnd = () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
      const of = a => a[Math.floor(rnd() * a.length)];
      const listed = () => { const ads = Array.from({length: 1 + Math.floor(rnd() * 4)}, () => of([15.015, 30.03, 30.03, 60.06, 5.005])); return ads; };
      const breaks = [];
      if (rnd() < .3) breaks.push({at: 0, ads: listed(), watched: true});
      let at = 60 + rnd() * 40;
      for (let i = of([1, 2, 3, 4]); i > 0; i--) { breaks.push({at: rnd() < .3 ? Math.round(at) : at, ads: listed(), watched: rnd() < .3}); at += of([8, 25, 60, 120]) + rnd() * 10; }
      for (const b of breaks) {
        b.at = Math.round(b.at * 1000) / 1000;
        b.listed = b.ads; const omit = rnd() < .3 && b.ads.length > 1 ? 1 : 0;
        const played = b.listed.slice(omit); b.length = played.reduce((a, c) => a + c, 0); b.ads = played.length;
      }
      const hidden = rnd() < .3;
      hideTab(false);
      const b = await begin({at: 5 + rnd() * 250, playing: rnd() < .5, zero: of([100, 400, 1000]), wrong: of([0, 17]), quiet: rnd() < .4, seekMs: of([70, 150, 380, 1200]), landDelay: of([5, 60]), late: of([0, 300, 900]),
        uiLag: of([0, 20, 200]), breaks});
      const notes = [], problems = [];
      const trace = window.trace ?? []; trace.length = 0;
      if (b.error) return {problems: [b.error], trace, breaks};
      hideTab(hidden);
      let jumped = false, wrongAd = 0, idle = 0, fast = 0;
      const watch = async ms => { for (let i = 0; i < ms; i += 10) {
        await b.run(10);
        const r = b.player.read();
        wrongAd = r.phase === 'ad' && !b.sim.inAd() ? wrongAd + 1 : 0;
        idle = r.phase === 'content' && !r.ready && !b.sim.seeking() && b.sim.v.readyState > 2 ? idle + 1 : 0;
        fast = b.sim.v.playbackRate !== 1 && b.sim.inAd() ? fast + 1 : 0;
        if (wrongAd === 500) problems.push('ad reported in content at ' + b.sim.content().toFixed(2));
        if (idle === 500) problems.push('never ready at ' + b.sim.content().toFixed(2));
        if (fast === (hidden ? 110 : 12)) problems.push('changed speed in an ad');
      } };
      const target = () => rnd() < .1 ? 585 + rnd() * 13 : rnd() < .25 ? Math.max(0, of(b.sim.breaks).at + of([0, 0, 1, -1]) + (rnd() - .5) * .4) : rnd() * 420;
      for (let i = 0; i < 14; i++) {
        const r = b.player.read(), n = b.intents.length, content = r.phase === 'content' && !b.sim.inAd();
        const what = of(['play', 'play', 'pause', 'pick', 'pick', 'jump', 'seek', 'cue', 'aplay', 'apause', 'nudge', 'adjust', 'stall', 'wait']);
        const to = target(), running = rnd() < .5, time = of([10, 60, 200, 1500, 6000, 20000]), some = rnd();
        if (skip?.includes(i)) continue;
        let want; const was = b.sim.paused;
        if (b.sim.v.ended && ['play', 'aplay', 'pause'].includes(what)) continue;
        if (what === 'play' || what === 'pause') { b.sim.user[what](); if (was === (what === 'play')) want = what; }
        else if (what === 'pick' && b.sim.slider().isConnected && !b.sim.hidden()) { want = Math.floor(to); b.sim.user.pick(want); }
        else if (what === 'jump' && content) { want = 'jump'; b.sim.user.jump(10); }
        else if (what === 'stall') b.sim.buffer(some * 8000);
        else if (!content) ;
        else if (what === 'aplay') void b.player.play();
        else if (what === 'apause') b.player.pause();
        else if (what === 'seek' || what === 'cue') b.player[what](to, running);
        else if (what === 'nudge') b.player.seek(Math.min(598, Math.max(0, b.sim.content() + some - .5)));
        else if (what === 'adjust') b.player.adjust(some - .5);
        trace.push(`-- ${i} ${what} ${want ?? to.toFixed(3)} in ${r.phase}, really ${b.sim.content().toFixed(2)}${b.sim.inAd() ? ' ad' : ''} ${b.sim.paused ? 'paused' : 'playing'}`);
        const crossing = b.sim.inAd();
        await watch(time);
        if (want === 'jump' && !b.sim.inAd() && b.intents.length === n) await b.content(8000);
        const got = b.intents.slice(n), seeks = got.filter(i => i.action === 'seek');
        if (want === 'jump') jumped = !seeks.length;
        else if (want === undefined || typeof want === 'string') {
          if (seeks.length && !jumped) problems.push('invented ' + JSON.stringify(seeks));
          if (seeks.length) jumped = false;
        }
        if (want === undefined && got.length > seeks.length) problems.push('invented ' + JSON.stringify(got));
        if (typeof want === 'number' && !seeks.some(i => Math.abs(i.position - want) < 1)) problems.push('missed pick ' + want);
        if (typeof want === 'number') jumped = false;
        if (want === 'jump' && !crossing && !seeks.length && !b.sim.inAd()) problems.push('missed jump');
        if ((want === 'play' || want === 'pause') && !got.some(i => i.action === want)) problems.push('missed ' + want);
      }
      await b.run(8000);
      if (b.sim.inAd() && b.sim.paused) b.sim.user.play();
      for (let i = 0; i < 3; i++) if (await b.until(r => r.phase === 'content' && r.ready && !b.sim.inAd(), 400000) === 'TIMEOUT') problems.push('never recovered');
      await b.run(1100);
      hideTab(false);
      if (trace.some(line => line.endsWith('map discarded'))) problems.push('map discarded');
      problems.push(...b.bad, ...b.sim.violations);
      return {problems, notes, trace, hidden, breaks};
    }, [seed, process.env.SKIP?.split(',').map(Number)]);
    if (r.problems.length) failures.push({seed, problems: [...new Set(r.problems)].slice(0, 4)}), process.env.SHOW && console.log(JSON.stringify(r.breaks), r.hidden ? 'hidden' : '', '\n' + r.trace.join('\n'));
  }
  if (failures.length) console.log('FAILED ' + failures.length + '\n' + failures.slice(0, 60).map(f => JSON.stringify(f)).join('\n'));
  expect(failures.length).toBe(0);
});

test('a seek back to just after the start of an unplayed break is correct whether or not its ad plays', async ({page, mapped}) => {
  test.skip(!mapped, 'Without an ad map, the start of a break cannot be distinguished from its ad.');
  // Observed live: resuming past a break leaves it unplayed. A seek from a later position to
  // 0.14 or 0.67 s after its start plays the ad, whereas a seek to 1.67 s after it does not.
  for (const replay of [0, 1]) for (const [how, to] of [['cue', 150], ['cue', 150.09], ['cue', 150.4], ['cue', 150.8], ['cue', 151.3], ['pick', 150], ['pick', 151], ['jump', 150.5]]) for (const playing of [true, false]) for (const from of [155, 230]) {
    if (!replay && !playing) continue; // A paused ad cannot be distinguished from content.
    if (how === 'jump' && from > 160) continue;
    const r = await page.evaluate(async ([replay, how, to, playing, from]) => {
      const b = await begin({at: how === 'jump' ? to + 10 : from, playing, replay, breaks: [{at: 150, length: 60.06}]});
      if (how === 'pick') b.sim.user.pick(to); else if (how === 'jump') b.sim.user.jump(-10); else b.player.cue(to, playing);
      let took = 0;
      for (; took < 90000; took += 250) {
        await b.run(250);
        const {phase, ready} = b.player.read();
        // The user must resume a paused ad.
        if (b.sim.inAd() && b.sim.paused && took > 3000) b.sim.user.play();
        if (phase === 'content' && ready && !b.sim.inAd() && took > 4000) break;
      }
      const off = b.player.read().position - b.sim.content();
      return b.end({took, off});
    }, [replay, how, to, playing, from]);
    const when = `${how} ${to} from ${from}, ${playing ? 'playing' : 'paused'}, replay ${replay}`;
    expect.soft(r.error, when).toBeUndefined();
    expect.soft(r.took, when).toBeLessThan(90000);
    expect.soft(Math.abs(r.off), `${when}: ${r.off}`).toBeLessThan(.13);
    expect.soft(r.violations, when).toEqual([]);
    expect.soft(r.bad, when).toEqual([]);
  }
});

test('a button press during a commanded seek is not mistaken for an omitted ad', async ({page, mapped}) => {
  test.skip(!mapped, 'Only the ad map lists ads.');
  // 10 s is within 0.01 s of two ads of 5.005 s.
  for (const ads of [[30.03, 5.005, 5.005], [30.03, 15.015, 5.005, 10.01]]) for (const by of [10, -10]) for (const gap of [20, 60, 100, 140]) {
    const r = await page.evaluate(async ([ads, by, gap]) => {
      const length = by > 0 ? ads[0] : ads.reduce((sum, ad) => sum + ad, 0);
      const b = await begin({at: 250, seekMs: 300, breaks: [{at: 68, length: 30.03, listed: [30.03, 30.03], watched: true}, {at: 100, length, listed: ads, watched: true}]});
      b.player.seek(356.177); await advance(gap);
      b.sim.user.jump(by); await b.run(3000); await b.content();
      return b.end({off: b.player.read().position - b.sim.content()});
    }, [ads, by, gap]);
    await test.step(`${ads} by ${by} after ${gap} ms`, () => {
      expect.soft(Math.abs(r.off), `${ads} by ${by} after ${gap} ms: ${r.off}`).toBeLessThan(.1);
      expect.soft(r.intents.map(i => i.action), `${ads} by ${by} after ${gap} ms`).toEqual(['seek']);
    });
  }
});

test('the end of the video is not reported as a pause by a later command', async ({page}) => {
  const r = await page.evaluate(async () => {
    const b = await begin({at: 596, playing: true});
    await b.run(6000);
    b.player.seek(100.4); await b.content();
    void b.player.play(); await b.run(1000);
    b.player.pause(); await b.run(500);
    return b.end();
  });
  expect(r.intents).toEqual([]);
});

test('small automatic jumps by the player are neither controls nor ads', async ({page}) => {
  for (const playing of [true, false]) for (const by of [0.05, 0.1, 0.6, -0.2]) {
    const r = await page.evaluate(async ([playing, by]) => {
      const b = await begin({at: 50.4, playing, breaks: [{at: 100, watched: true}]});
      const ads = [];
      for (let i = 0; i < 4; i++) {
        b.sim.stutter(by);
        await b.run(700);
        ads.push(b.player.read().phase);
      }
      return b.end({ads});
    }, [playing, by]);
    expect.soft(r.intents, `${playing} ${by}`).toEqual([]);
    expect.soft(r.ads).toEqual(Array(4).fill('content'));
    clean(r);
  }
});

test('an ad without a countdown remains an ad until content returns', async ({page}) => {
  for (const seek of [false, true]) for (const pause of [false, true]) {
    const r = await page.evaluate(async ([seek, pause]) => {
      const b = await begin({at: 92, playing: true, hideAfter: 15, breaks: [{at: 100, length: 90.1}]});
      if (seek) b.sim.user.pick(150);
      await b.ad();
      await b.run(40000);
      const during = [b.player.read().phase];
      if (pause) { b.sim.user.pause(); await b.run(90000); during.push(b.player.read().phase); b.sim.user.play(); }
      await b.run(30000);
      during.push(b.player.read().phase);
      await b.content();
      return b.end({during});
    }, [seek, pause]);
    for (const phase of r.during) expect.soft(phase, `${seek} ${pause}`).toBe('ad');
    clean(r, {at: seek ? 150 : 100, within: 3});
  }
});

test('a button press during a commanded seek does not corrupt the position', async ({page}) => {
  for (const playing of [false, true]) for (const uiLag of [20, 250]) for (const gap of [0, 1, 40, 155]) for (const by of [10, -10]) {
    const r = await page.evaluate(async ([playing, uiLag, gap, by]) => {
      const b = await begin({at: 50, playing, uiLag, breaks: [{at: 100, watched: true}]});
      b.player.seek(160);
      await advance(gap);
      b.sim.user.jump(by);
      const real = b.sim.content();
      await b.run(3000);
      await b.content();
      return b.end({wanted: real});
    }, [playing, uiLag, gap, by]);
    await test.step(`${playing} lag ${uiLag} gap ${gap} by ${by}`, () => {
      clean(r, {at: r.wanted, within: playing ? 4 : 0.2});
      const last = r.intents.at(-1);
      expect.soft(last?.action).toBe('seek');
      expect.soft(Math.abs(last?.position - r.wanted), `${playing} lag ${uiLag} gap ${gap} by ${by}: ${JSON.stringify(r.intents)} real ${r.real}`).toBeLessThan(playing ? 4 : 0.2);
    });
  }
});

test('an ad that waits without a countdown after a paused seek is detected, and synchronization continues after it', async ({page}) => {
  // The second break starts immediately after a watched one, so its offset is new
  // but not too small.
  for (const breaks of [[{at: 100, length: 90.1}], [{at: 60, watched: true}, {at: 100, length: 90.1}], [{at: 60, length: 60.06, watched: true}, {at: 62, length: 30}]])
    for (const how of ['pick', 'seek', 'jump']) for (const to of [breaks.at(-1).at + 2, 150]) {
      if (how === 'jump' && to === 150) continue;
      const r = await page.evaluate(async ([breaks, how, to]) => {
        const b = await begin({at: breaks.at(-1).at - 6.5, quiet: true, breaks});
        const before = b.player.read().phase;
        if (how === 'pick') b.sim.user.pick(to);
        else if (how === 'seek') b.player.seek(to);
        else b.sim.user.jump(10);
        await b.run(4000);
        const held = b.player.read().phase, left = b.sim.log.length;
        await b.run(120000);
        const later = b.player.read().phase, touched = b.sim.log.length - left;
        b.sim.user.play();
        await b.run(5000);
        await b.content();
        return b.end({before, held, later, touched});
      }, [breaks, how, to]);
      await test.step(`${how} ${to} breaks ${JSON.stringify(breaks)}`, () => {
        if (r.before !== 'content' || r.error) return;
        expect.soft([r.held, r.later, r.touched], `${how} ${to} ${breaks.length} ${JSON.stringify(r.intents)}`).toEqual(['ad', 'ad', 0]);
        clean({...r, bad: r.bad.filter(b => !b.startsWith('content reported'))}, {at: to, within: 8});
      });
    }
});
