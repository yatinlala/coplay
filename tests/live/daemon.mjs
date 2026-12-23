// Usage: node daemon.mjs [PORT_A PORT_B]. Without ports, both windows belong to the
// virtual machine's Chrome. With two ports, each side uses its own browser, and no
// connection opens until `return connect('A')` runs. The daemon keeps one CDP
// connection for each browser, because Chrome requests approval for every
// connection, and runs the JavaScript that cdp.py sends to ./sock. See
// docs/live-testing.md. For local use only: any process that can open the socket
// controls the browser.
import { chromium } from '@playwright/test';
import net from 'node:net';
import fs from 'node:fs';

process.umask(0o077);
const sock = new URL('sock', import.meta.url).pathname;
fs.rmSync(sock, {force: true});
// Chrome started with --remote-debugging-port publishes its WebSocket address over HTTP.
// Remote debugging enabled in chrome://inspect does not and requires the fixed path.
const open = async (port, timeout) => {
  const listed = await fetch(`http://127.0.0.1:${port}/json/version`).then(reply => reply.ok, () => false);
  return chromium.connectOverCDP(listed ? `http://127.0.0.1:${port}` : `ws://127.0.0.1:${port}/devtools/browser`, {timeout, noDefaults: true});
};
const ports = process.argv.slice(2);
const browser = ports.length ? undefined : await open(19223, 1800000);
const context = browser?.contexts()[0];
// Commands that are still running fail when the browser disconnects. Exit afterwards, so
// that "npm run live -- up" connects again instead of reusing an unusable connection.
browser?.on('disconnected', () => setTimeout(() => process.exit(1), 1000));
const sides = {}; // with two browsers, A and B, each {browser, context}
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
  // A command that is interrupted closes its connection before the reply is written.
  client.on('error', () => {});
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
