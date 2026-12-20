// node daemon.mjs [PORT_A PORT_B]. Without ports: both windows in one Chrome.
// With two: one browser per side; nothing connects until `return connect('A')`.
// Holds one CDP connection per browser (Chrome asks for approval on each) and runs the
// JavaScript sent to ./sock by cdp.py. See docs/live-testing.md. Local use only: whoever
// can open the socket controls the browser.
import { chromium } from '@playwright/test';
import net from 'node:net';
import fs from 'node:fs';

process.umask(0o077);
const sock = new URL('sock', import.meta.url).pathname;
fs.rmSync(sock, {force: true});
const open = (port, timeout) => chromium.connectOverCDP(`ws://127.0.0.1:${port}/devtools/browser`, {timeout, noDefaults: true});
const ports = process.argv.slice(2);
const browser = ports.length ? undefined : await open(19223, 1800000);
const context = browser?.contexts()[0];
const sides = {}; // With two browsers: A and B, each {browser, context}
const connect = async (name, timeout = 110000) => {
  const side = await open(ports['AB'.indexOf(name)], timeout);
  sides[name] = {browser: side, context: side.contexts()[0]};
  side.on('disconnected', () => console.log(new Date().toISOString(), name, 'disconnected'));
  console.log(new Date().toISOString(), name, 'connected');
  return `${name} connected, Peacock players open: ${peacock(name).length}`;
};
const peacock = name => (name ? [sides[name].context] : context ? [context] : Object.values(sides).map(s => s.context))
  .flatMap(c => c.pages()).filter(p => p.url().startsWith('https://www.peacocktv.com/watch/playback/'));
const wait = ms => new Promise(done => setTimeout(done, ms));
const g = {browser, context, sides, connect, peacock, wait, store: {}};
const Async = Object.getPrototypeOf(async () => {}).constructor;
net.createServer({allowHalfOpen: true}, client => {
  let code = '';
  client.on('data', data => { code += data; });
  client.on('end', async () => {
    let out;
    try {
      out = await new Async('g', `const {browser, context, sides, connect, peacock, store, wait} = g; ${code}`)(g);
    } catch (error) {
      out = 'ERR ' + error.message.split('\n').slice(0, 3).join(' ').replace(/\S+:\/\/\S+/g, '<url>');
    }
    client.end(typeof out === 'string' ? out : JSON.stringify(out, null, 1) ?? 'undefined');
  });
}).listen(sock);
console.log(ports.length ? 'ready' : 'connected', peacock().length);
