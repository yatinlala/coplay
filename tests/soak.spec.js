import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { appendFile, readFile } from 'node:fs/promises';
import { profile } from './browser.js';
import { fixture, watch } from './party.js';

// Keep the same two player tabs open, because navigation would hide leaked sessions.
test('repeated pair, resync and disconnect release player resources', async ({}, info) => {
  const cycles = Number(process.env.CYCLES ?? 5);
  if (!Number.isSafeInteger(cycles) || cycles < 3) throw Error('CYCLES must be an integer >= 3');
  test.setTimeout(30000 + cycles * 25000);
  const clip = info.outputPath('clip.webm');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i',
    'testsrc2=size=160x90:rate=5:duration=32', '-g', '5', '-c:v', 'libvpx', clip]);
  const body = fixture((await readFile(clip)).toString('base64'), 1000, true, 32);
  const errors = [];
  const contexts = [];
  async function side() {
    const context = await profile();
    contexts.push(context);
    context.on('weberror', e => errors.push(e.error().message));
    const {page, pair} = await watch(context, body);
    const cdp = await context.newCDPSession(page);
    async function send(action, text = '') {
      const reply = await pair.evaluate(request => chrome.tabs.sendMessage(
        Number(new URL(location.href).searchParams.get('tab')), request), {action, text, localOnly: true});
      if (reply.failure) throw Error(reply.failure);
      return reply;
    }
    async function wait(field, value) {
      let state;
      await expect.poll(async () => {
        state = await send('inspect');
        if (state.error) throw Error(state.error);
        // A resync stops both engines for a moment, which is displayed as an error until they restart.
        return state.syncError || state[field];
      }, {timeout: 15000, intervals: [50, 100]}).toBe(value);
      return state;
    }
    async function sample() {
      await cdp.send('HeapProfiler.collectGarbage');
      const {usedSize} = await cdp.send('Runtime.getHeapUsage');
      const {documents, nodes, jsEventListeners} = await cdp.send('Memory.getDOMCounters');
      return {usedSize, documents, nodes, jsEventListeners};
    }
    return {send, wait, sample};
  }
  try {
    const host = await side(), guest = await side();
    const both = [host, guest];
    let baseline;
    for (let cycle = 1; cycle <= cycles; cycle++) {
      await host.send('create');
      await guest.send('join', (await host.wait('phase', 'offer')).code);
      await host.send('accept', (await guest.wait('phase', 'answer')).code);
      await Promise.all(both.map(s => s.wait('sync', 'paused')));
      await both[cycle % 2].send('sync');
      await Promise.all(both.map(s => s.wait('sync', 'paused')));
      await Promise.all(both.map(s => s.send('disconnect')));
      const samples = await Promise.all(both.map(s => s.sample()));
      await appendFile(info.outputPath('resources.jsonl'), JSON.stringify({cycle, samples}) + '\n');
      expect(errors).toEqual([]);
      if (cycle === 2) baseline = samples;
      if (cycle > 2) for (const [i, current] of samples.entries()) {
        expect(current.documents).toBeLessThanOrEqual(baseline[i].documents);
        expect(current.jsEventListeners).toBeLessThanOrEqual(baseline[i].jsEventListeners);
        expect(current.nodes).toBeLessThanOrEqual(baseline[i].nodes + 8);
        // Allow time for the bounded diagnostic logs to fill and for Chromium to
        // warm up.
        expect(current.usedSize).toBeLessThan(baseline[i].usedSize + 4 * 1024 * 1024);
      }
    }
  } finally {
    await Promise.all(contexts.map(c => c.close()));
  }
});
