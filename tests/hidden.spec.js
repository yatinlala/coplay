import { test, expect } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { id, executablePath, extensionArgs } from './browser';
import { fixture } from './party';

// Playwright keeps every page visible and disables Chrome's throttling of hidden
// pages. This test therefore starts the browser without Playwright and uses the
// DevTools protocol directly.
async function browser(port) {
  const data = mkdtempSync(join(tmpdir(), 'coplay-'));
  const child = spawn(executablePath, ['--headless=new', '--mute-audio', '--no-sandbox', '--no-first-run', '--remote-debugging-port=0',
    `--user-data-dir=${data}`, ...extensionArgs,
    // Chrome runs the timers of a page that was hidden for five minutes only once per minute. Apply
    // this after five seconds.
    '--enable-features=IntensiveWakeUpThrottling:grace_period_seconds/5',
    '--ignore-certificate-errors', `--host-resolver-rules=MAP www.peacocktv.com 127.0.0.1:${port}`, '--autoplay-policy=no-user-gesture-required',
    'about:blank'], {stdio: ['ignore', 'ignore', 'pipe']});
  const address = await new Promise(done => {
    let text = '';
    child.stderr.on('data', part => { text += part; const found = /ws:\/\/\S+/.exec(text); if (found) done(found[0]); });
  });
  const socket = new WebSocket(address);
  await new Promise(done => { socket.onopen = done; });
  let count = 0;
  const waiting = new Map();
  socket.onmessage = ({data: text}) => { const m = JSON.parse(text); waiting.get(m.id)?.(m); waiting.delete(m.id); };
  const call = (method, params = {}, sessionId) => new Promise((done, fail) => {
    waiting.set(++count, m => m.error ? fail(new Error(method + ' ' + m.error.message)) : done(m.result));
    socket.send(JSON.stringify({id: count, method, params, sessionId}));
  });
  async function open(url, background) {
    const {targetId} = await call('Target.createTarget', {url, background});
    const {sessionId} = await call('Target.attachToTarget', {targetId, flatten: true});
    return {
      show: () => call('Target.activateTarget', {targetId}),
      async run(code) {
        const {result, exceptionDetails} = await call('Runtime.evaluate', {expression: `(async () => { ${code} })()`, awaitPromise: true, returnByValue: true, userGesture: true}, sessionId);
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
        return result.value;
      },
    };
  }
  return {open, close() { socket.close(); child.kill(); return new Promise(done => child.on('exit', () => { rmSync(data, {recursive: true, force: true, maxRetries: 5}); done(); })); }};
}

const wait = ms => new Promise(done => setTimeout(done, ms));

test('stays in sync while one tab is hidden for minutes', async ({}, info) => {
  const minutes = Number(process.env.HIDDEN ?? 2);
  test.setTimeout(minutes * 60000 + 120000);
  const file = name => info.outputPath(name);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=test', '-keyout', file('key'), '-out', file('cert')], {stdio: 'ignore'});
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc2=size=160x90:rate=10:duration=${minutes * 60 + 200}`,
    '-f', 'lavfi', '-i', `sine=duration=${minutes * 60 + 200}`, '-c:a', 'libopus', '-b:a', '16k', '-g', '10', '-b:v', '60k', '-c:v', 'libvpx', file('clip.webm')]);
  // The clip includes sound, like a real episode, because Chrome pauses silent
  // videos in hidden tabs.
  const body = fixture(readFileSync(file('clip.webm')).toString('base64'), 100000, true, minutes * 60 + 190).replace(' muted', '');
  const server = createServer({key: readFileSync(file('key')), cert: readFileSync(file('cert'))}, (_, reply) => {
    reply.setHeader('content-type', 'text/html');
    reply.end(body);
  }).listen(0, '127.0.0.1');
  await new Promise(done => server.once('listening', done));
  const open = [];
  const sides = [];
  try {
    for (let i = 0; i < 2; i++) {
      const b = await browser(server.address().port);
      open.push(b);
      const page = await b.open('https://www.peacocktv.com/watch/playback/vod/test');
      await expect.poll(() => page.run('return document.querySelector("video")?.readyState ?? 0')).toBeGreaterThan(2);
      const panel = await b.open(`chrome-extension://${id}/pair.html?tab=0`, true);
      await expect.poll(() => panel.run('return !!globalThis.chrome?.tabs')).toBe(true);
      const tab = await panel.run(`for (const t of await chrome.tabs.query({})) try { if ((await chrome.tabs.sendMessage(t.id, 'status')).state) return t.id } catch {}`);
      const ask = request => panel.run(`return chrome.tabs.sendMessage(${tab}, ${JSON.stringify(request)})`);
      sides.push({b, page, ask, at: () => page.run('const v = document.querySelector("video"); return {t: v.currentTime, wall: Date.now() / 1000, paused: v.paused, hidden: document.hidden}')});
    }
    const [host, guest] = sides;
    const code = async (side, phase) => {
      await expect.poll(async () => (await side.ask({action: 'inspect'})).phase, {timeout: 16000}).toBe(phase);
      return (await side.ask({action: 'inspect'})).code;
    };
    const synced = mode => expect.poll(async () => (await Promise.all(sides.map(s => s.ask({action: 'inspect'})))).map(s => s.sync).join(), {timeout: 20000}).toBe(`${mode},${mode}`);
    const gap = async () => {
      const [a, b] = await Promise.all(sides.map(s => s.at()));
      expect(a.paused).toBe(b.paused);
      return Math.abs(a.t - b.t - (a.paused ? 0 : a.wall - b.wall));
    };
    await host.ask({action: 'create', text: '', localOnly: true});
    await guest.ask({action: 'join', text: await code(host, 'offer'), localOnly: true});
    await host.ask({action: 'accept', text: await code(guest, 'answer')});
    await synced('paused');
    await host.page.run('await document.querySelector("video").play()');
    await synced('playing');

    for (const hidden of sides) {
      const other = await hidden.b.open('about:blank');
      await other.show();
      await expect.poll(async () => (await hidden.at()).hidden).toBe(true);
      const gaps = [];
      for (const end = Date.now() + minutes * 30000; Date.now() < end; await wait(2000)) gaps.push(await gap());
      const shown = sides.find(s => s !== hidden);
      const slow = {};
      for (const action of ['pause', 'play']) {
        const start = Date.now();
        await shown.page.run(`await document.querySelector("video").${action}()`);
        await expect.poll(async () => (await hidden.at()).paused, {timeout: 15000, intervals: [100]}).toBe(action === 'pause');
        slow[action] = Date.now() - start;
        await synced(action === 'pause' ? 'paused' : 'playing');
        await wait(6000);
        expect(await gap()).toBeLessThan(0.35);
      }
      console.log(`${hidden === host ? 'host' : 'guest'} hidden: largest gap ${Math.max(...gaps.slice(2)).toFixed(3)} s, reacts to`, slow);
      expect(Math.max(...gaps.slice(2))).toBeLessThan(0.35);
      await hidden.page.show();
      await expect.poll(async () => (await hidden.at()).hidden).toBe(false);
    }
  } catch (error) {
    for (const side of sides) {
      const {events, player} = await side.ask({action: 'report'});
      console.log([...events.slice(-25), ...player.slice(-12), JSON.stringify(await side.at())].join('\n'));
    }
    throw error;
  } finally {
    await Promise.all(open.map(b => b.close()));
    server.close();
  }
});
