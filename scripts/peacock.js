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
  if (process.argv[2] === '--smoke') {
    const cdp = await page.context().newCDPSession(page);
    const {frameTree} = await cdp.send('Page.getFrameTree');
    const {executionContextId} = await cdp.send('Page.createIsolatedWorld', {
      frameId: frameTree.frame.id, worldName: 'finger-seek-test',
    });
    const {result, exceptionDetails} = await cdp.send('Runtime.evaluate', {
      contextId: executionContextId, awaitPromise: true, returnByValue: true,
      expression: `(${smoke})(${seekPeacock})`,
    });
    if (exceptionDetails) throw new Error(result.description);
    console.table(result.value);
  }
} finally {
  await browser.close(); // Disconnect Playwright, not the existing tab/context.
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
