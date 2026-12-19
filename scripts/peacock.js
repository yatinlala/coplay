// Opt-in only: attach to the user's existing Chrome, never launch a profile.
import { chromium } from '@playwright/test';

// Node 24 strips TypeScript; execute the same helper in a Chromium isolated world.
import { seekPeacock } from '../src/adapters/peacock-seek.ts';

const browser = await chromium.connectOverCDP('ws://127.0.0.1:19223/devtools/browser', {
  timeout: 90000, noDefaults: true,
});
try {
  const pages = browser.contexts()[0].pages().filter(page =>
    page.url().startsWith('https://www.peacocktv.com/watch/playback/'));
  if (pages.length !== 1) throw new Error('Open exactly one Peacock playback tab');
  const [page] = pages;
  console.log(await page.evaluate(() => {
    const slider = document.querySelector('input[data-testid="scrubber-bar"]');
    const video = document.querySelector('video#core-video-shaka') ?? document.querySelector('video');
    if (!video) throw new Error('No video');
    return {
      position: slider?.valueAsNumber, total: slider?.max, raw: video.currentTime,
      paused: video.paused, ready: video.readyState,
      countdown: document.querySelector('[data-testid="countdown"]')?.checkVisibility() ?? false,
    };
  }));
  if (process.argv[2] === '--adapter') {
    // Bundle the real Player adapter and run it in an isolated world.
    const { build } = await import('vite');
    const [{output}] = await build({logLevel: 'error', configFile: false, publicDir: false, build: {
      write: false, minify: false, lib: {entry: 'src/adapters/peacock-player.ts', formats: ['iife'], name: 'finger'},
    }});
    console.table(await isolated(page, `(async () => {${output[0].code}; return (${adapter})(typeof finger === 'function' ? finger : finger.peacockPlayer)})()`));
  }
  if (process.argv[2] === '--smoke') {
    console.table(await isolated(page, `(${smoke})(${seekPeacock})`));
  }
} finally {
  await browser.close(); // Disconnect Playwright, not the existing tab/context.
}

async function isolated(page, expression) {
  const cdp = await page.context().newCDPSession(page);
  const {frameTree} = await cdp.send('Page.getFrameTree');
  const {executionContextId} = await cdp.send('Page.createIsolatedWorld', {
    frameId: frameTree.frame.id, worldName: 'finger-seek-test',
  });
  const {result, exceptionDetails} = await cdp.send('Runtime.evaluate', {
    contextId: executionContextId, awaitPromise: true, returnByValue: true, expression,
  });
  if (exceptionDetails) throw new Error(result.description);
  return result.value;
}

// Paused between 13:20 and 18:20 in the recorded episode, all already watched.
async function adapter(create) {
  const v = document.querySelector('video#core-video-shaka') ?? document.querySelector('video');
  const slider = () => document.querySelector('input[data-testid="scrubber-bar"]');
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const begin = slider()?.valueAsNumber;
  if (!v.paused || slider()?.max !== '3543' || !(begin >= 800 && begin <= 1100)) {
    throw new Error('Expected the recorded episode paused near 16:05');
  }
  const rows = [];
  const player = await create();
  player.onIntent(intent => rows.push({step: 'UNEXPECTED intent ' + JSON.stringify(intent)}));
  function record(step) {
    const {phase, position, playing, ready} = player.read();
    rows.push({step, phase, position, playing, ready, raw: v.currentTime, ui: slider()?.valueAsNumber});
  }
  async function go(target) {
    if (player.read().phase !== 'content') throw new Error('Not content; stopped ' + JSON.stringify(rows));
    player.seek(target);
    const start = performance.now();
    while (!player.read().ready && performance.now() - start < 8000) await wait(20);
    record(`seek ${target} (${Math.round(performance.now() - start)} ms)`);
    await wait(1500);
    record('settled');
  }
  try {
    record('calibrated');
    for (const target of [975.4, 975.9, 975.9, 810.35, 965.6]) await go(target);
    await player.play();
    await wait(1500);
    record('playing');
    await go(player.read().position + 0.4);
    player.pause();
    await wait(1500);
    record('paused');
    await go(965);
  } finally {
    player.pause();
    player.close();
  }
  return rows;
}

// Only for the known, previously watched segment in the recorded episode.
async function smoke(seek) {
  const v = document.querySelector('video#core-video-shaka') ?? document.querySelector('video');
  const slider = () => document.querySelector('input[data-testid="scrubber-bar"]');
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const readings = [];
  function record(step) {
    readings.push({step, raw: v.currentTime, ui: slider()?.valueAsNumber, paused: v.paused});
  }
  function check() {
    if (!v.isConnected || !slider() || document.querySelector('[data-testid="countdown"]')?.checkVisibility()) {
      throw new Error('Content unavailable; stopped');
    }
  }
  async function go(position) {
    check();
    if (!v.paused) throw new Error('Expected paused content');
    const done = new Promise(resolve => v.addEventListener('seeked', () => resolve(true), {once: true}));
    seek(position);
    if (!await Promise.race([done, wait(8000)])) throw new Error('Missing seeked event');
    record(`seek ${position}`);
    await wait(1200);
    check();
    record('settled');
  }
  check();
  if (!v.paused || slider().max !== '3543' || slider().valueAsNumber !== 965 || Math.abs(v.currentTime - 1025) > 1) {
    throw new Error('Expected the original paused 16:05 test point');
  }
  record('initial');
  await go(975);
  await go(965);
  await v.play();
  await wait(350);
  check();
  record('playing');
  v.pause();
  await wait(1000);
  record('paused');
  return readings;
}
