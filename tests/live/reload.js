// Reloads the unpacked extension, then both Peacock tabs. store.id is the extension
// ID.
const X = `chrome-extension://${store.id}/pair.html`;
const root = await browser.newBrowserCDPSession();
const open = async () => {
  const opened = context.waitForEvent('page', {predicate: p => p.url().startsWith(X), timeout: 15000});
  const {targetId} = await root.send('Target.createTarget', {url: X, newWindow: true, background: true});
  const page = await opened;
  const {windowId} = await root.send('Browser.getWindowForTarget', {targetId});
  await root.send('Browser.setWindowBounds', {windowId, bounds: {windowState: 'minimized'}});
  return page;
};
store.token = null;
await store.panel?.close().catch(() => {});
const page = await open();
await page.evaluate(() => { setTimeout(() => chrome.runtime.reload(), 100); });
await wait(4000);
await page.close().catch(() => {});
store.panel = await open();
[store.A, store.B] = await Promise.all(peacock().map(async p => [await p.evaluate(() => screenX), p]))
  .then(all => all.sort((a, b) => a[0] - b[0]).map(([, p]) => p));
await Promise.all([store.A, store.B].map(p => p.reload({waitUntil: 'domcontentloaded'}).catch(() => {})));
await wait(12000);
return 'now ' + await store.panel.evaluate(() => chrome.runtime.getManifest().version);
