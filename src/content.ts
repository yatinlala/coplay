import { contentId, peacockPlayer, peacockReady, trace, unexplainedPause } from './adapters/peacock-player';
import { peacock as player } from './adapters/peacock';
const {video} = player;
import { diagnostics } from './diagnostics';
import { note } from './diagnostics/report';
import { overlay } from './overlay';
import { createParty, type PairAction } from './extension/session';

const recorder = diagnostics(player);
const party = createParty({video, contentId, ready: peacockReady, attach: peacockPlayer, trace, unexplainedPause});
export type Status = ReturnType<typeof recorder.status>;
export type Action = 'status' | 'start' | 'stop' | 'export' | 'play' | 'pause' | 'seek';

// Show and record what is going on.
let last = '';
let sampled = 0;
let paired = false;
let ended = 0;
setInterval(() => {
  const status = party.status();
  if (status.phase === 'idle' && !paired) return;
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
    // While it's paused, people still wonder why, e.g. after opening the lid.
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
    case 'play': await player.play(); break;
    case 'pause': player.pause(); break;
    case 'seek': {
      const video = player.video();
      if (!video || !Number.isFinite(video.duration)) throw new Error('No finite video duration');
      player.seek(Math.min(video.currentTime + 10, video.duration));
      break;
    }
    default: throw new Error('Unknown action');
  }
  return recorder.status();
}

chrome.runtime.onMessage.addListener((action, _sender, reply) => {
  handle(action).then(reply, error => reply({failure: error.message}));
  return true;
});
window.addEventListener('pagehide', () => party.close('Player tab navigated away'));
