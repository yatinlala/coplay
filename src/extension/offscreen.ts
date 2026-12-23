import type { FrameMessage, OffscreenMessage } from './link';

// Forwards messages between the Peacock tabs and the sandboxed frame that owns the connections.
//
// WebRTC must not run in this document. Chrome lets extension pages list the network interfaces.
// It then puts local addresses into the pairing code and binds each socket to the address of one
// interface. Such a connection does not recover after Wi-Fi was lost for 150 s (tests/network). In a
// sandboxed frame, WebRTC behaves as it does on a website.
const frame = document.querySelector('iframe')!; // offscreen.html contains the frame.
const ports = new Map<number, chrome.runtime.Port>();
let count = 0;

const loaded = new Promise<void>(done => {
  window.addEventListener('message', async ({source, data}: MessageEvent<FrameMessage>) => {
    if (source !== frame.contentWindow) return;
    switch (data.kind) {
      case 'loaded': return done();
      case 'message': return ports.get(data.port)?.postMessage(data.message);
      case 'tab': {
        const exists = await chrome.runtime.sendMessage({action: 'tab', tab: data.tab}).catch(() => true);
        return post({kind: 'exists', id: data.id, exists});
      }
      default: data satisfies never;
    }
  });
});

function post(message: OffscreenMessage) {
  // A sandboxed frame has no origin that could be specified here.
  void loaded.then(() => frame.contentWindow?.postMessage(message, '*'));
}

chrome.runtime.onConnect.addListener(port => {
  const tab = port.sender?.tab?.id;
  if (tab === undefined) return port.disconnect();
  const id = ++count;
  ports.set(id, port);
  post({kind: 'connect', port: id, tab});
  port.onMessage.addListener(message => post({kind: 'message', port: id, message}));
  port.onDisconnect.addListener(() => {
    ports.delete(id);
    post({kind: 'disconnect', port: id});
  });
});

// `runtime.getManifest` is missing in an offscreen document, so the worker passes the version in
// the address.
frame.src = 'connection.html' + location.search;
