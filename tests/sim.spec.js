import { test, expect } from '@playwright/test';
import { build } from 'vite';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { executablePath } from './browser.js';
import { scheduler } from './clock.js';
import { installSim } from './peacock-sim.js';
import { model } from './sim/model.js';
import { network } from './sim/network.js';
import { channel } from './sim/port.js';
import { run } from './sim/world.js';
import { adMap, scenario, shrink } from './sim/scenario.js';

test('reducing a failure preserves the failed property and the original event times', async () => {
  const events = scenario(1).events;
  const trigger = events.at(-1);
  const reduced = await shrink({events}, 'S1', async input => ({failure: input.events.includes(trigger) ? 'S1' : 'L1'}));
  expect(reduced.events).toEqual([trigger]);
});

test.use({launchOptions: {executablePath}});
// Controls used by the simulated user are not trusted events, so `trusted` accepts the
// events that the fixture marks.
async function harness(page, trusted = false) {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', r => r.fulfill({contentType: 'text/html', body: '<body></body>'}));
  await page.goto('https://www.peacocktv.com/watch/playback/vod/test');
  await page.evaluate(data => { Object.assign(window, data); }, {
    bundle: (await readFile('build/extension/content.js', 'utf8')).replace(/(\w+)\.isTrusted/g, trusted ? '($1.fake||$1.isTrusted)' : '$&'), script: await readFile('build/extension/connection.js', 'utf8'),
    fixture: installSim.toString(),
    manifest: JSON.parse(await readFile('build/extension/manifest.json', 'utf8')),
  });
  await page.addScriptTag({content: `${scheduler}\n${network}\n${channel}\n${model}`});
  return async input => {
    const result = await page.evaluate(run, input);
    expect(errors).toEqual([]);
    return result;
  };
}

// Seed 567: after buffering, a queued correction caused a seek directly to the
// break.
const bufferedBreak = {latency: 67, skew: 37570, players: [{at: 20, seekMs: 85}, {at: 20, seekMs: 223, hideAfter: 2, zero: 551, breaks: [{at: 28, length: 9}]}],
      events: [{at: 5000, side: 'host', action: 'play'}, {at: 8715, action: 'outage', ms: 5274},
        {at: 10500, side: 'guest', action: 'buffer', ms: 1268}]};

// With an ad map, the players insert breaks into raw time as they play.
const mapped = input => ({...input, players: input.players.map(p => ({...p, inserted: true}))});

for (const [name, mode] of [['measured', input => input], ['ad map', mapped]])
test(`two packaged sessions (${name}): deterministic replay, safety and recovery`, async ({page}) => {
  const first = Number(process.env.SIM_SEED ?? 0), count = Number(process.env.SIM_COUNT ?? 8);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(count) || count < 1) throw Error('Invalid seed or count');
  test.setTimeout(60000 + count * 5000);
  const run = await harness(page), execute = input => run(mode(input));
  // Check intents independently, so that equal but incorrect positions or modes also
  // fail.
  const base = {latency: 45, skew: 31000, players: [{at: 20}, {at: 20}]};
  const outage = {at: 8000, action: 'outage', ms: 12000};
  for (const side of ['host', 'guest']) {
    const seek = {at: 9000, side, action: 'seek', to: 143};
    const paused = await execute({...base, events: [outage, seek], expected: 'paused', target: seek.to});
    expect(paused.failure, JSON.stringify(paused)).toBeUndefined();
    const play = {at: 5000, side, action: 'play'};
    const stalled = await execute({...base, events: [play, {at: 8000, side, action: 'buffer', ms: 4000}], expected: 'playing'});
    expect(stalled.failure, JSON.stringify(stalled)).toBeUndefined();
    const replaced = await execute({...base, events: [{at: 6000, side, action: 'replace'}], expected: 'paused'});
    expect(replaced.failure, JSON.stringify(replaced)).toBeUndefined();
    const pause = {at: 9500, side, action: 'pause'};
    const stopped = await execute({...base, events: [play, outage, pause], expected: 'paused'});
    expect(stopped.failure, JSON.stringify(stopped)).toBeUndefined();
  }
  // These histories are fixed, so that changes to the generator do not affect them.
  // Queued snapshots moved the guest past the measured landing position before the
  // host's cue.
  for (const input of [
    {latency: 77, skew: 63330, players: [{at: 20, seekMs: 176}, {at: 20, seekMs: 272, breaks: [{at: 28, length: 4}]}],
      events: [{at: 5000, side: 'host', action: 'play'}, {at: 9086, action: 'outage', ms: 9964}]}, // 159
    {latency: 73, skew: 35451, players: [{at: 20, seekMs: 246, breaks: [{at: 28, length: 8}]}, {at: 20, seekMs: 216, breaks: [{at: 28, length: 3}]}],
      events: [{at: 5000, side: 'host', action: 'play'}, {at: 10363, action: 'outage', ms: 8532}]}, // 396
    bufferedBreak,
    // Seed 819: buffering moved the guest back across a short watched break.
    {latency: 147, skew: 23340, players: [{at: 20, seekMs: 109}, {at: 20, seekMs: 271, hideAfter: 2, zero: 224, breaks: [{at: 28, length: 3}]}],
      events: [{at: 5000, side: 'host', action: 'play'}, {at: 8797, action: 'outage', ms: 9753},
        {at: 10500, side: 'host', action: 'buffer', ms: 2958}]},
  ]) {
    const recovery = await execute(input);
    expect(recovery.failure, JSON.stringify(recovery)).toBeUndefined();
  }
  for (let seed = first; seed < first + count; seed++) {
    const input = scenario(seed);
    const result = await execute(input);
    if (result.failure) {
      const reduced = await shrink(input, result.failure, execute);
      const revision = execFileSync('git', ['rev-parse', '--short', 'HEAD']).toString().trim();
      throw Error(`${result.failure} ${revision} SIM_SEED=${seed} SIM_COUNT=1 npm run sim\n${JSON.stringify(reduced)}\n${JSON.stringify(await execute(reduced))}`);
    }
    if (seed === first) expect(await execute(input)).toEqual(result);
  }
});

test('ad map: different breaks, controls near breaks, replaced players and late or wrong maps', async ({page}) => {
  const first = Number(process.env.SIM_SEED ?? 0), count = Number(process.env.SIM_COUNT ?? 8);
  test.setTimeout(60000 + count * 5000);
  const execute = await harness(page, true);
  for (const input of [
    // Seed 8: Two commands arrived together, and the second one paused the ad that the first seek
    // had just reached.
    {"assist": true, "players": [{"inserted": true, "at": 20, "seekMs": 211, "zero": 276, "breaks": [{"at": 32, "length": 9.009, "ads": 2, "listed": [6.006, 3.003]}], "lengthsAfter": 15000, "hideAfter": 2, "late": 286, "countdownLead": 496}, {"inserted": true, "at": 15, "seekMs": 185, "zero": 205, "breaks": [{"at": 32, "length": 10.01, "ads": 1, "listed": [10.01]}], "hideAfter": 4, "late": 772}], "latency": 112, "skew": 27695, "events": [{"at": 5000, "side": "host", "action": "play"}, {"at": 14878, "side": "guest", "action": "jump", "by": 10}]},
    // Seed 161: The guest was paused 0.05 s before a break and assumed that the ad had started.
    {"assist": true, "players": [{"inserted": true, "at": 20, "seekMs": 99, "zero": 454, "breaks": [{"at": 24.77, "length": 35.035, "ads": 3, "listed": [10.01, 15.015, 10.01]}], "late": 226}, {"inserted": true, "at": 20, "seekMs": 188, "zero": 343, "breaks": [{"at": 24.77, "length": 10.01, "ads": 1, "listed": [10.01]}], "lengthsAfter": 1000, "late": 566, "countdownLead": 622, "lag": 79}], "latency": 24, "skew": 12443, "events": [{"at": 5000, "side": "host", "action": "play"}, {"at": 9991, "side": "host", "action": "pause"}]},
    // Seed 153: The end of an earlier seek was mistaken for the end of a delayed scrubber seek.
    {"assist": true, "players": [{"inserted": true, "at": 20, "seekMs": 100, "zero": 342, "breaks": [{"at": 30.29, "length": 10.01, "ads": 1, "listed": [15.015, 10.01]}, {"at": 58, "length": 16.016, "ads": 2, "listed": [10.01, 6.006]}], "lag": 74}, {"inserted": true, "at": 20, "seekMs": 191, "zero": 184, "breaks": [{"at": 30.29, "length": 10.01, "ads": 1, "listed": [10.01]}, {"at": 58, "length": 30.03, "ads": 2, "listed": [15.015, 15.015]}], "hideAfter": 5, "late": 200, "uiLag": 361, "lag": 61}], "latency": 81, "skew": 92345, "events": [{"at": 5000, "side": "guest", "action": "play"}, {"at": 14453, "side": "guest", "action": "jump", "by": -10}, {"at": 54710, "side": "host", "action": "seek", "to": 29}, {"at": 85528, "side": "host", "action": "pause"}]},
    // Seed 229: The user selected a second that Peacock moves to the end of a played break.
    {"assist": true, "players": [{"inserted": true, "at": 20, "seekMs": 157, "zero": 596, "breaks": [{"at": 33.85, "length": 15.015, "ads": 1, "listed": [15.015, 15.015]}], "late": 332}, {"inserted": true, "at": 20, "seekMs": 165, "zero": 670, "breaks": [{"at": 33.85, "length": 25.025, "ads": 2, "listed": [15.015, 10.01]}], "uiLag": 205}], "latency": 21, "skew": 6067, "events": [{"at": 5000, "side": "guest", "action": "play"}, {"at": 45753, "side": "guest", "action": "seek", "to": 33}]},
  ]) {
    const result = await execute(input);
    expect(result.failure, JSON.stringify(result)).toBeUndefined();
  }
  for (let seed = first; seed < first + count; seed++) {
    const input = adMap(seed), {failure} = await execute(input);
    expect(failure, `seed ${seed}: ${JSON.stringify(input)}`).toBeUndefined();
  }
});

test('a button that skips into an ad starts the ads of both players together', async ({page}) => {
  const execute = await harness(page, true);
  const length = 30.03, breaks = [{at: 60, length, ads: 1, listed: [length]}];
  for (const side of ['host', 'guest']) for (const watched of [undefined, 'host', 'guest']) {
    if (watched === side) continue;
    const at = 40000, player = name => ({inserted: true, at: 20, breaks: breaks.map(b => ({...b, watched: name === watched}))});
    const result = await execute({assist: true, players: [player('host'), player('guest')], latency: 40, skew: 5000,
      events: [{at: 5000, side: 'host', action: 'play'}, {at, side, action: 'jump', by: 10}]});
    const when = `${side} skips, watched by ${watched ?? 'nobody'}`;
    expect(result.failure, when + JSON.stringify(result.failure)).toBeUndefined();
    const again = result.history.find(([time, a, b]) => time > at + 2000 && a === 'playing' && b === 'playing');
    // Two consecutive ads would take 60 s.
    expect.soft(again[0] - at, when).toBeLessThan(length * 1000 + 9000);
    expect.soft(again[3], when).toBeGreaterThan(60);
  }
});

test('an ad map that contradicts the player is replaced by measurements', async ({page}) => {
  const execute = await harness(page);
  // None of the listed ads has the length of the break.
  const result = await execute(mapped({latency: 45, skew: 31000, players: [{at: 20}, {at: 20, breaks: [{at: 28, length: 30, listed: [47]}]}],
    events: [{at: 5000, side: 'host', action: 'play'}]}));
  expect(result.failure, JSON.stringify(result)).toBeUndefined();
});

// Build each mutant in memory and never overwrite the extension under test. A
// timeout or an unrelated exception does not count as detecting the mutant.
test('the checker rejects wrong consensus, ad controls and timer leaks', async ({page}) => {
  const execute = await harness(page);
  const race = {players: [{at: 20}, {at: 20}], latency: 60, skew: 500, ordered: true, events: [
    {at: 5000, action: 'outage', ms: 5000},
    {at: 5500, side: 'guest', action: 'seek', to: 210},
    {at: 6000, side: 'host', action: 'seek', to: 80},
  ]};
  const ads = scenario(0);
  for (const input of [race, ads]) expect((await execute(input)).failure).toBeUndefined();
  for (const [path, before, after, input, failure] of [
    ['sync/engine.ts', 'return command(m.intent);', "return command({action: 'seek', position: target});", race, 'L2:seek'],
    ['adapters/peacock/player.ts', "note('ad (entry, settle)', entry, settle);", 'video.pause();', ads, 'S1:host:pause'],
    ['sync/engine.ts', 'if (snapshot.playing && age > Math.max(500, timing.rtt)) return;', '', bufferedBreak, 'S1:guest:ad replay'],
    ['extension/session.ts', 'clearInterval(monitor);', '', race, 'L8:timer leak'],
  ]) {
    const [{output}] = await build({configFile: false, logLevel: 'error', build: {
      write: false, lib: {name: 'mutant', entry: 'src/extension/content.ts', formats: ['iife']},
    }, plugins: [{name: 'mutate', enforce: 'pre', transform(code, id) {
      if (!id.endsWith('/src/' + path)) return;
      expect(code.split(before)).toHaveLength(2);
      return code.replace(before, after);
    }}]});
    await page.evaluate(code => { window.bundle = code; }, output[0].code);
    expect((await execute(input)).failure, path).toBe(failure);
  }
});
