// The service worker only manages the offscreen document. Chrome stops the worker when it is idle,
// so it holds no state.
export type WorkerRequest = { action: 'find' | 'create' } | { action: 'tab'; tab: number };

let creating: Promise<void> | undefined;

// Returns whether the offscreen document exists. Chrome allows only one.
async function find(create: boolean) {
  await creating;
  if (await chrome.offscreen.hasDocument()) return true;
  if (!create) return false;
  creating ??= chrome.offscreen.createDocument({
    url: `offscreen.html?version=${chrome.runtime.getManifest().version}`, reasons: [chrome.offscreen.Reason.WEB_RTC],
    justification: 'Keeps the connection of a watch party open while the Peacock page reloads',
  }).finally(() => { creating = undefined; });
  await creating;
  return true;
}

function handle(request: WorkerRequest): Promise<boolean> {
  switch (request.action) {
    case 'find': return find(false);
    case 'create': return find(true);
    case 'tab': return chrome.tabs.get(request.tab).then(() => true, () => false);
    default:
      request satisfies never;
      return Promise.resolve(false);
  }
}

chrome.runtime.onMessage.addListener((request, _sender, reply) => {
  handle(request).then(reply, () => reply(false));
  return true;
});
