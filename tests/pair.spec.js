import { test, expect } from '@playwright/test';
import { deflateSync, inflateSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { profile, openPopup } from './browser';

function change(code, fields) {
  const data = JSON.parse(inflateSync(Buffer.from(code.slice(8), 'base64url')));
  return 'COPLAY1:' + deflateSync(JSON.stringify({...data, ...fields})).toString('base64url');
}

async function reject(ui, code, message) {
  await ui.fill('#input', code);
  await ui.click('#submit');
  await expect(ui.locator('#error')).toContainText(message);
}

async function pairing(context, join = false) {
  const page = context.pages()[0];
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<video></video>' }));
  await page.goto('https://www.peacocktv.com/watch/test');
  const popup = await openPopup(page);
  const opened = context.waitForEvent('page');
  await popup.click(join ? '#join' : '#pair');
  const pair = await opened;
  await popup.close();
  await pair.check('#local');
  return pair;
}

test('a direct connection between two independent profiles persists after the pairing window closes', async ({}, info) => {
  const a = await profile();
  const b = await profile();
  try {
    const host = await pairing(a);
    const guest = await pairing(b, true);
    await host.click('#create');
    await expect(host.locator('#status')).toHaveText('Invitation ready');
    const offer = await host.inputValue('#code');
    expect(offer).toMatch(/^COPLAY1:/);
    // Chrome hides local addresses from websites, but not from extension pages.
    const {sdp} = JSON.parse(inflateSync(Buffer.from(offer.slice(8), 'base64url')));
    for (const line of sdp.match(/^a=candidate:.*typ host/gm)) expect(line).toMatch(/ [0-9a-f-]{36}\.local /);
    await host.click('#copy');
    await expect(host.locator('#copy')).toHaveText('Copied');
    await reject(guest, offer.slice(0, -10), 'incomplete');
    await reject(guest, change(offer, {created: 0}), 'expired');
    await reject(guest, change(offer, {version: '0.4.0'}), 'the other person is using 0.4.0. Install the same version');
    await reject(guest, change(offer, {version: undefined}), 'the other person is using an older version');
    await reject(guest, change(offer, {sdp: 'x'.repeat(50000)}), 'incomplete');
    await reject(guest, change(offer, {sdp: 'v=0\r\nm=application fake\r\na=candidate:1 typ relay'}), 'Invalid direct');
    await guest.fill('#input', offer);
    await guest.click('#submit');
    await expect(guest.locator('#status')).toHaveText('Answer ready');
    const answer = await guest.inputValue('#code');
    await reject(host, offer, 'Expected an answer');
    await reject(host, change(answer, {session: crypto.randomUUID()}), 'another invitation');
    await host.fill('#input', answer);
    await host.click('#submit');
    for (const ui of [host, guest]) {
      await expect(ui.locator('#status')).toHaveText('Direct P2P', {timeout: 12000});
      await expect(ui.locator('#detail')).toHaveText(/host → host · RTT \d+ ms/);
    }
    await host.screenshot({path: info.outputPath('connected.png')});
    // The report explains what happened without exposing codes or addresses.
    const saving = host.waitForEvent('download');
    await host.click('#save');
    const text = await readFile(await (await saving).path(), 'utf8');
    const saved = JSON.parse(text);
    expect(saved.events.join()).toContain('connected');
    expect(saved.state.phase).toBe('connected');
    expect(text).not.toMatch(/COPLAY1|candidate|\.local|https?:|[0-9a-f]{8}-[0-9a-f]{4}-|(\d{1,3}\.){3}\d/i);
    const url = guest.url();
    await guest.close();
    const reopened = await b.newPage();
    await reopened.goto(url);
    await expect(reopened.locator('#status')).toHaveText('Direct P2P');
    await reopened.click('#reset');
    await expect(host.locator('#status')).toHaveText('Pair again', {timeout: 18000});
    await host.click('#reset');
    await host.click('#create');
    await expect(host.locator('#status')).toHaveText('Invitation ready');
    await reopened.fill('#input', change(await host.inputValue('#code'), {secret: crypto.randomUUID()}));
    await reopened.click('#submit');
    await expect(reopened.locator('#status')).toHaveText('Answer ready');
    await host.fill('#input', await reopened.inputValue('#code'));
    await host.click('#submit');
    await expect(host.locator('#detail')).toContainText('Wrong session or pairing secret');
    await expect(reopened.locator('#status')).toHaveText('Pair again');
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});

test('TURN requires consent, valid client credentials and explicit persistence', async ({}, info) => {
  const context = await profile();
  try {
    const ui = await pairing(context);
    await expect(ui.locator('#relay')).toBeDisabled();
    await ui.uncheck('#local');
    await expect(ui.locator('#relay')).not.toBeChecked();
    await ui.check('#relay');
    await ui.setViewportSize({width: 500, height: 690});
    await ui.screenshot({path: info.outputPath('turn.png')});
    for (const bad of ['not-json', '{"urls":"turn:relay.invalid"}',
        JSON.stringify({urls: 'https://relay.invalid', username: 'a', credential: 'private'})]) {
      await ui.fill('#server', bad);
      await ui.click('#create');
      await expect(ui.locator('#error')).toContainText('TURN JSON');
      await expect(ui.locator('#error')).not.toContainText('private');
      await expect(ui.locator('#status')).toHaveText('Pair two browsers');
    }
    await ui.reload();
    await expect(ui.locator('#relay')).not.toBeChecked();
    expect(await ui.evaluate(() => localStorage.getItem('turn'))).toBeNull();
  } finally {
    await context.close();
  }
});
