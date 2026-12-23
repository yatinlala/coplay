import { clock } from './clock';
import { createHub } from './hub';
import type { FrameMessage, OffscreenMessage, TabMessage } from './link';

// Runs in a sandboxed frame without any Chrome API. See offscreen.ts.
const version = new URLSearchParams(location.search).get('version') ?? '';
const pages = new Map<number, {receive?: (message: TabMessage) => void; disconnect?: () => void}>();
const questions = new Map<number, (exists: boolean) => void>();
let count = 0;

function post(message: FrameMessage) { window.parent.postMessage(message, '*'); }

const hub = createHub(tab => new Promise(done => {
  const id = ++count;
  questions.set(id, done);
  post({kind: 'tab', id, tab});
}), version, clock);

window.addEventListener('message', ({source, data}: MessageEvent<OffscreenMessage>) => {
  if (source !== window.parent) return;
  switch (data.kind) {
    case 'connect': {
      const page: NonNullable<ReturnType<typeof pages.get>> = {};
      const {port, tab} = data;
      pages.set(port, page);
      return hub.connect(tab, {
        postMessage: message => post({kind: 'message', port, message}),
        onMessage: {addListener: listener => { page.receive = listener; }},
        onDisconnect: {addListener: listener => { page.disconnect = listener; }},
      });
    }
    case 'message': return pages.get(data.port)?.receive?.(data.message);
    case 'disconnect':
      pages.get(data.port)?.disconnect?.();
      pages.delete(data.port);
      return;
    case 'exists':
      questions.get(data.id)?.(data.exists);
      questions.delete(data.id);
      return;
    default: data satisfies never;
  }
});
post({kind: 'loaded'});
