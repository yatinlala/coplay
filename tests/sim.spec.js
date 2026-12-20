import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { executablePath } from './browser.js';
import { scheduler } from './clock.js';
import { installSim } from './peacock-sim.js';
import { network } from './sim/network.js';
import { run } from './sim/world.js';
import { scenario, shrink } from './sim/scenario.js';

test('shrinking keeps the failure property and original event times', async () => {
  const events = scenario(1).events;
  const trigger = events.at(-1);
  const reduced = await shrink({events}, 'S1', async input => ({failure: input.events.includes(trigger) ? 'S1' : 'L1'}));
  expect(reduced.events).toEqual([trigger]);
});

test.use({launchOptions: {executablePath}});
test('two packaged sessions: deterministic replay, safety and recovery', async ({page}) => {
  const first = Number(process.env.SIM_SEED ?? 0), count = Number(process.env.SIM_COUNT ?? 8);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(count) || count < 1) throw Error('Invalid seed or count');
  test.setTimeout(60000 + count * 5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', r => r.fulfill({contentType: 'text/html', body: '<body></body>'}));
  await page.goto('https://www.peacocktv.com/watch/playback/vod/test');
  await page.evaluate(data => { Object.assign(window, data); }, {
    bundle: await readFile('build/extension/content.js', 'utf8'), fixture: installSim.toString(),
    manifest: JSON.parse(await readFile('build/extension/manifest.json', 'utf8')),
  });
  await page.addScriptTag({content: `${scheduler}\n${network}`});
  const execute = async input => {
    const result = await page.evaluate(run, input);
    expect(errors).toEqual([]);
    return result;
  };
  // Independent intent oracles: equal but wrong positions/modes must fail too.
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
  // Freeze the histories independently of future generator changes. Queued
  // snapshots took the guest past the measured landing before the host's cue.
  for (const input of [
    {latency: 77, skew: 63330, players: [{at: 20, seekMs: 176}, {at: 20, seekMs: 272, breaks: [{at: 28, length: 4}]}],
      events: [{at: 5000, side: 'host', action: 'play'}, {at: 9086, action: 'outage', ms: 9964}]}, // 159
    {latency: 73, skew: 35451, players: [{at: 20, seekMs: 246, breaks: [{at: 28, length: 8}]}, {at: 20, seekMs: 216, breaks: [{at: 28, length: 3}]}],
      events: [{at: 5000, side: 'host', action: 'play'}, {at: 10363, action: 'outage', ms: 8532}]}, // 396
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
