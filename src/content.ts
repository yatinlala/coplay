import { Peer } from './transport/peer';
import { contentId, peacockPlayer, peacockReady, trace, unexplainedPause } from './adapters/peacock-player';
import { synchronize } from './sync/engine';
import type { Clock } from './sync/contracts';
import { decode } from './transport/bundle';
import { peacock as player } from './adapters/peacock';
import { diagnostics } from './diagnostics';
import { note, report } from './diagnostics/report';
import { describe } from './status';
import { overlay } from './overlay';

const probe = diagnostics(player);
export type Status = ReturnType<typeof probe.status>;
export type Action = 'status' | 'start' | 'stop' | 'export' | 'play' | 'pause' | 'seek';

export type PairAction = { action: 'inspect' | 'disconnect' | 'sync' | 'trace' | 'report' }
  | { action: 'create' | 'join'; localOnly: boolean; text: string }
  | { action: 'accept'; text: string };
let peer: Peer | undefined;
let engine: ReturnType<typeof synchronize> | undefined;
let starting = false;
let syncError = '';
let interrupted = false; // Peacock, not a person, stopped the playing video
let used: { video: unknown; content: string } | undefined; // by the latest engine

const clock: Clock = {
  now: () => performance.now(),
  after(ms, callback) {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  },
};

async function startSync(current: Peer, role: 'host' | 'guest') {
  if (starting || (engine && engine.status().mode !== 'stopped')) return;
  starting = true;
  syncError = '';
  // A restart pauses both players first; carry on as before it.
  const before = engine?.status().desired;
  engine = undefined;
  try {
    // People often pair before opening a video or during its first ads.
    const connected = () => current.status().phase === 'connected';
    let next: Awaited<ReturnType<typeof peacockPlayer>> | undefined;
    for (let tries = 1; !next; ) {
      while (connected() && !peacockReady()) await new Promise(resolve => setTimeout(resolve, 500));
      if (!connected()) return;
      try { next = await peacockPlayer(); } catch (error) {
        if (peacockReady() && ++tries > 3) throw error;
      }
    }
    if (!connected()) return next.close();
    // The adapter seeks after ads, so it must not outlive the engine.
    const ready = next;
    const held = {...ready, onIntent(listener: Parameters<typeof ready.onIntent>[0]) {
      const unlisten = ready.onIntent(listener);
      return () => { unlisten(); ready.close(); };
    }};
    // A new player for the same video starts by itself. That is nobody's wish to play.
    const replaced = used && used.video !== player.video() && used.content === contentId();
    const resume = before || (replaced ? before : undefined);
    engine = synchronize(role, held, current.transport(), clock, resume);
    if (interrupted) engine.play();
    interrupted = false;
  } catch (error) {
    syncError = (error as Error).message;
  } finally {
    used = {video: player.video(), content: contentId()};
    starting = false;
  }
}

function resync() {
  engine?.close();
  peer!.requestSync();
  peer!.onsync?.();
}

// After a network or playback error, Peacock returns with a new player. Also
// start again once someone opened another episode.
setInterval(() => {
  if (peer?.status().phase !== 'connected' || starting || !used) return;
  if (player.video() !== used.video && performance.now() - unexplainedPause() < 5000) interrupted = true;
  if (!peacockReady()) return;
  if (player.video() !== used.video || contentId() !== used.content) resync();
}, 1000);

// Show and record what is going on.
let last = '';
let sampled = 0;
let paired = false;
let ended = 0;
setInterval(() => {
  if (!peer && !last) return;
  const status = pairStatus();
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
    overlay(now - ended < 20000 || player.video()?.paused ? `${status.error || 'Disconnected'} · no longer in sync` : '', false);
  } else {
    paired = false;
    overlay('', false);
  }
}, 250);

function state() {
  const sync = engine?.status();
  const link = peer?.status();
  return {
    ...(link ?? {phase: 'idle' as const}),
    ad: sync?.localAd ? (sync.playing ? 'local' : 'held') : sync?.peerAd ? 'peer' : '',
    sync: starting ? 'starting' : sync?.mode ?? 'stopped',
    syncError: sync?.error || syncError,
    lost: !starting && !player.video(),
    ready: sync?.ready,
    position: sync?.position,
  };
}
export type State = ReturnType<typeof state>;
const pairStatus = () => ({...state(), text: describe(state())});
export type PairStatus = ReturnType<typeof pairStatus>;

async function pairing(request: PairAction) {
  switch (request.action) {
    case 'trace': return {...pairStatus(), trace};
    case 'report': {
      const {code: _, ...state} = {code: '', ...pairStatus()};
      return report({...state, ...engine?.status()}, trace);
    }
    case 'inspect': break;
    case 'disconnect': peer?.close(); peer = undefined; break;
    case 'create':
    case 'join': {
      const invite = request.action === 'join' ? await decode(request.text, 'offer') : undefined;
      if (peer && peer.status().phase !== 'closed') throw new Error('Already pairing');
      const next = new Peer(request.localOnly);
      peer = next;
      engine = undefined;
      syncError = '';
      interrupted = false;
      // Late messages brought both up to date, unless a side stopped meanwhile.
      next.onreturn = () => { if (!starting && engine?.status().mode === 'stopped') resync(); };
      next.onsync = () => void startSync(next, invite ? 'guest' : 'host');
      next.start(invite).catch(error => next.close(error.message));
      break;
    }
    case 'accept':
      if (!peer) throw new Error('No active invitation');
      await peer.accept(request.text);
      break;
    case 'sync':
      if (peer?.status().phase !== 'connected') throw new Error('Not connected');
      resync();
      break;
    default: throw new Error('Unknown pairing request');
  }
  return pairStatus();
}

async function handle(action: Action | PairAction) {
  if (typeof action === 'object') return pairing(action);
  switch (action) {
    case 'start': probe.start(); break;
    case 'stop': probe.stop(); break;
    case 'status': break;
    case 'export': return { trace: probe.trace };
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
  return probe.status();
}

chrome.runtime.onMessage.addListener((action, _sender, reply) => {
  handle(action).then(reply, error => reply({failure: error.message}));
  return true;
});
window.addEventListener('pagehide', () => peer?.close('Player tab navigated away'));
