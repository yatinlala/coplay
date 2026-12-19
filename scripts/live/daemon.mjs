// Holds one CDP connection (Chrome asks for approval on each) and runs the
// JavaScript sent to ./sock by cdp.py. See HANDOFF.md. Local use only: whoever
// can open the socket controls the browser.
import { chromium } from '@playwright/test';
import net from 'node:net';
import fs from 'node:fs';

process.umask(0o077);
const sock = new URL('sock', import.meta.url).pathname;
fs.rmSync(sock, {force: true});
const browser = await chromium.connectOverCDP('ws://127.0.0.1:19223/devtools/browser', {timeout: 1800000, noDefaults: true});
const context = browser.contexts()[0];
const peacock = () => context.pages().filter(p => p.url().startsWith('https://www.peacocktv.com/watch/playback/'));
const wait = ms => new Promise(done => setTimeout(done, ms));
const g = {browser, context, peacock, wait, store: {}};
const Async = Object.getPrototypeOf(async () => {}).constructor;
net.createServer({allowHalfOpen: true}, client => {
  let code = '';
  client.on('data', data => { code += data; });
  client.on('end', async () => {
    let out;
    try {
      out = await new Async('g', `const {browser, context, peacock, store, wait} = g; ${code}`)(g);
    } catch (error) {
      out = 'ERR ' + error.message.split('\n').slice(0, 3).join(' ').replace(/\S+:\/\/\S+/g, '<url>');
    }
    client.end(typeof out === 'string' ? out : JSON.stringify(out, null, 1) ?? 'undefined');
  });
}).listen(sock);
console.log('connected', peacock().length);
