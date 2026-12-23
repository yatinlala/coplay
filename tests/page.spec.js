import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { openPopup, profile } from './browser';

// Follows the structure recorded on Peacock. The addresses must not leave the page.
const description = (resolved, more) => ({duration: 600, periods: [{start: 0, duration: 600, events: {sgai: {
  opportunities: [{id: '100.5', presentationTime: 100.5, spliceStrategy: 'insert'}, {id: '300', presentationTime: 300, spliceStrategy: 'insert'}], resolved}}, ...more}]});
const ads = {targetIds: {'100.5': {assets: [{uri: 'https://ads.example/secret', duration: 15.015}, {uri: 'https://ads.example/secret', duration: 30.03}], tracking: ['https://ads.example/secret']}, 300: {assets: []}}};
const files = {
  '/one.psf': description([{adsResponse: ads}]), '/late.psf': description([]), '/ads.json': ads,
  '/live.psf': description([], {start: 50}), '/broken.psf': '{', '/other.json': {targetIds: {'100.5': {assets: [{duration: 5}]}}},
};

test('the page script passes only break times to the content script and leaves responses intact', async () => {
  const context = await profile();
  try {
    const page = await context.newPage();
    await page.route('**/*', route => {
      const body = files[new URL(route.request().url()).pathname];
      return body ? route.fulfill({contentType: route.request().url().includes('.psf') ? 'application/vnd.psf+json' : 'application/json', body: typeof body === 'string' ? body : JSON.stringify(body)})
        : route.fulfill({contentType: 'text/html', body: '<body></body>'});
    });
    await page.goto('https://www.peacocktv.com/watch/playback/vod/test');
    const load = (path, type = '') => page.evaluate(([path, type]) => new Promise(done => {
      window.published ??= [];
      if (!window.listening) document.addEventListener('coplay-maps', e => published.push(e.detail));
      window.listening = true;
      const request = new XMLHttpRequest();
      request.open('GET', path);
      request.responseType = type;
      request.onloadend = () => setTimeout(() => done({status: request.status, size: request.response?.length ?? request.response?.byteLength ?? 0, published: published.splice(0)}));
      request.send();
    }), [path, type]);
    const breaks = result => JSON.parse(result.published.at(-1)).at(-1).breaks.map(({at, ads}) => [at, ads]);
    for (const type of ['', 'arraybuffer', 'json']) {
      const result = await load('/one.psf', type);
      expect(breaks(result), type).toEqual([[100.5, [15.015, 30.03]], [300, []]]);
      expect(result.published.join('')).not.toContain('secret');
      if (type !== 'json') expect(result.size).toBe(JSON.stringify(files['/one.psf']).length);
    }
    expect(breaks(await load('/late.psf'))).toEqual([[100.5, undefined], [300, undefined]]);
    expect(breaks(await load('/ads.json'))).toEqual([[100.5, [15.015, 30.03]], [300, []]]);
    for (const path of ['/live.psf', '/broken.psf', '/other.json']) expect((await load(path)).published, path).toEqual([]);
  } finally {
    await context.close();
  }
});

test('the page script preserves the native method and handles a reused request once', async () => {
  const context = await profile();
  try {
    const page = await context.newPage();
    await page.route('**/*', route => route.request().url().endsWith('.psf')
      ? route.fulfill({contentType: 'application/vnd.psf+json', body: JSON.stringify(files['/one.psf'])})
      : route.fulfill({contentType: 'text/html', body: '<iframe></iframe>'}));
    await page.goto('https://www.peacocktv.com/watch/playback/vod/test');
    const result = await page.evaluate(async () => {
      const {open} = XMLHttpRequest.prototype, published = [];
      const native = document.querySelector('iframe').contentWindow.XMLHttpRequest.prototype.open;
      const describe = f => [f.name, f.length, Function.prototype.toString.call(f).replace('open', ''), 'prototype' in f];
      let error;
      try { open.call({}, 'GET', '/'); } catch (e) { error = e.message; }
      document.addEventListener('coplay-maps', e => published.push(JSON.parse(e.detail).length));
      const request = new XMLHttpRequest();
      for (let i = 0; i < 3; i++) {
        request.open('GET', '/none.psf');
        request.open('GET', '/one.psf');
        await new Promise(done => { request.onloadend = done; request.send(); });
      }
      return {wrapped: describe(open), native: describe(native), error, published};
    });
    expect(result.wrapped).toEqual(result.native);
    expect(result.error).toContain('Illegal invocation');
    expect(result.published).toEqual([1, 2, 3]);
  } finally {
    await context.close();
  }
});

test('the packaged content script receives the ad map of the current video', async ({}, info) => {
  const clip = info.outputPath('clip.webm');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=size=16x16:rate=5:duration=20', '-c:v', 'libvpx', clip]);
  const video = (await readFile(clip)).toString('base64');
  const context = await profile();
  try {
    const page = await context.newPage();
    let duration;
    await page.route('**/*', route => route.request().url().endsWith('.psf')
      ? route.fulfill({contentType: 'application/vnd.psf+json', body: JSON.stringify(description([{adsResponse: ads}], {duration}))})
      : route.fulfill({contentType: 'text/html', body: `<video id="core-video-shaka" src="data:video/webm;base64,${video}"></video>`}));
    await page.goto('https://www.peacocktv.com/watch/playback/vod/test');
    await page.waitForFunction(() => document.querySelector('video').duration > 0);
    duration = await page.evaluate(() => document.querySelector('video').duration);
    const popup = await openPopup(page);
    const trace = () => popup.evaluate(async () => {
      for (const tab of await chrome.tabs.query({})) {
        const reply = await chrome.tabs.sendMessage(tab.id, {action: 'trace'}).catch(() => undefined);
        if (reply?.trace) return reply.trace.join('\n');
      }
      throw new Error('No content script');
    });
    expect(await trace()).not.toContain('map (');
    await page.evaluate(() => { const request = new XMLHttpRequest(); request.open('GET', '/one.psf'); request.send(); });
    await expect.poll(trace).toContain(`${duration.toFixed(2)} 2.00 map (duration, breaks)`);
  } finally {
    await context.close();
  }
});
