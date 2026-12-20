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
  const base = {...scenario(1), players: [{at: 20}, {at: 20}]};
  const outage = {at: 8000, action: 'outage', ms: 12000};
  for (const side of ['host', 'guest']) {
    const seek = {at: 9000, side, action: 'seek', to: 143};
    const paused = await execute({...base, events: [outage, seek], expected: 'paused', target: seek.to});
    expect(paused.failure, JSON.stringify(paused)).toBeUndefined();
    const play = {at: 5000, side, action: 'play'};
    const pause = {at: 9500, side, action: 'pause'};
    const stopped = await execute({...base, events: [play, outage, pause], expected: 'paused'});
    expect(stopped.failure, JSON.stringify(stopped)).toBeUndefined();
  }
  const ads = await execute({...scenario(0), expected: 'playing'});
  expect(ads.failure, JSON.stringify(ads)).toBeUndefined();
  // Seed 159: a queued snapshot moves the guest ahead just before the host
  // sends both back to the exact position measured after a guest-only ad.
  // Seed 396: both sides have breaks, with slightly different resume times.
  for (const seed of [159, 396]) {
    const recovery = await execute({...scenario(seed), expected: 'playing'});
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
