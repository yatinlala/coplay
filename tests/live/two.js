// Opens Coplay's page in each of two browsers (A and B) and
// finds the players. store.ids = [ID_A, ID_B]. Reload the Peacock tabs after you
// install Coplay.
store.token = null;
for (const panel of store.panels ?? []) await panel.close().catch(() => {});
const panels = [];
for (const [i, name] of ['A', 'B'].entries()) {
  const X = `chrome-extension://${store.ids[i]}/pair.html`;
  const {browser, context} = sides[name];
  const root = await browser.newBrowserCDPSession();
  const opened = context.waitForEvent('page', {predicate: p => p.url().startsWith(X), timeout: 15000});
  const {targetId} = await root.send('Target.createTarget', {url: X, newWindow: true, background: true});
  panels.push(await opened);
  const {windowId} = await root.send('Browser.getWindowForTarget', {targetId});
  await root.send('Browser.setWindowBounds', {windowId, bounds: {windowState: 'minimized'}});
  await root.detach();
  const tabs = peacock(name);
  if (tabs.length !== 1) throw new Error(`${name}: ${tabs.length} Peacock players open, need 1`);
  store[name] = tabs[0];
}
store.panels = panels;
return 'versions ' + await Promise.all(panels.map(p => p.evaluate(() => chrome.runtime.getManifest().version)));
