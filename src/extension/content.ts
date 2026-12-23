import { contentId, peacockPlayer, peacockReady, trace, unexplainedPause } from '../adapters/peacock/player';
import { probe, video } from '../adapters/peacock/dom';
import { currentStream } from '../adapters/peacock/track';
import { diagnostics } from '../diagnostics/probe';
import { note } from '../diagnostics/report';
import { keepAwake } from './awake';
import { overlay } from './overlay';
import { createParty, type PairAction } from './session';
import type { WorkerRequest } from './worker';

const recorder = diagnostics(probe);
const party = createParty({video: currentStream, contentId, ready: peacockReady, attach: peacockPlayer, trace, unexplainedPause, keepAwake}, async create => {
  const request: WorkerRequest = {action: create ? 'create' : 'find'};
  return await chrome.runtime.sendMessage(request) ? chrome.runtime.connect() : undefined;
});
export type Status = ReturnType<typeof recorder.status>;
export type Action = 'status' | 'start' | 'stop' | 'export';

// Display the party status over the video and record changes for the report.
let last = '';
let sampled = 0;
let paired = false;
let ended = 0;
setInterval(() => {
  const status = party.status();
  if (status.phase === 'idle' && !paired) return;
  // The party ended while the page was reloading.
  if (status.phase === 'closed' && status.error && !last) paired = true;
  const now = performance.now();
  const key = [status.phase, 'away' in status && status.away ? 'away' : '', status.sync, status.ad, status.lost ? 'no video' : '',
    status.syncError, 'error' in status ? status.error : ''].filter(Boolean).join(' | ');
  if (key !== last || (status.phase === 'connected' && now - sampled > 10000)) {
    note(`${key} @${status.position?.toFixed(2) ?? '?'}` + ('rtt' in status ? ` rtt ${status.rtt}` : ''));
    last = key;
    sampled = now;
  }
  if (status.phase === 'connected') {
    paired = true;
    ended = 0;
    overlay(status.text, !status.away && !status.lost && !status.ad && ['playing', 'paused'].includes(status.sync));
  } else if (paired && status.phase === 'closed') {
    ended ||= now;
    // Keep the message while the video is paused, because the user may return long
    // after the party ended, for example after reopening a laptop.
    overlay(now - ended < 20000 || video()?.paused ? `${status.error || 'Disconnected'} · no longer in sync` : '', false);
  } else {
    paired = false;
    overlay('', false);
  }
}, 250);

async function handle(action: Action | PairAction) {
  if (typeof action === 'object') return party.handle(action);
  switch (action) {
    case 'start': recorder.start(); break;
    case 'stop': recorder.stop(); break;
    case 'status': break;
    case 'export': return {trace: recorder.trace};
    default:
      action satisfies never;
      throw new Error('Unknown action');
  }
  return recorder.status();
}

chrome.runtime.onMessage.addListener((action, _sender, reply) => {
  handle(action).then(reply, error => reply({failure: error.message}));
  return true;
});
// The next page continues the party.
window.addEventListener('pagehide', party.save);
// Chrome closes the port of a page that it keeps for the back button.
window.addEventListener('pageshow', event => { if (event.persisted) party.reconnect(); });
