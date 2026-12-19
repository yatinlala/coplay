import { Peer } from './transport/peer';
import { contentId, peacockPlayer, peacockReady, trace } from './adapters/peacock-player';
import { synchronize } from './sync/engine';
import type { Clock } from './sync/contracts';
import { decode } from './transport/bundle';
import { peacock as player } from './adapters/peacock';
import { diagnostics } from './diagnostics';

const probe = diagnostics(player);
export type Status = ReturnType<typeof probe.status>;
export type Action = 'status' | 'start' | 'stop' | 'export' | 'play' | 'pause' | 'seek';

export type PairAction = { action: 'inspect' | 'disconnect' | 'sync' | 'trace' }
  | { action: 'create' | 'join'; localOnly: boolean; text: string }
  | { action: 'accept'; text: string };
let peer: Peer | undefined;
let engine: ReturnType<typeof synchronize> | undefined;
let starting = false;
let syncError = '';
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
  const resume = engine?.status().desired || undefined;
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
    engine = synchronize(role, held, current.transport(), clock, resume);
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
  if (peer?.status().phase !== 'connected' || starting || !used || !peacockReady()) return;
  if (player.video() !== used.video || contentId() !== used.content) resync();
}, 1000);

function pairStatus() {
  const sync = engine?.status();
  return {
    ...(peer?.status() ?? {phase: 'idle' as const}),
    ad: sync?.localAd ? (sync.playing ? 'local' : 'held') : sync?.peerAd ? 'peer' : '',
    sync: starting ? 'starting' : sync?.mode ?? 'stopped',
    syncError: sync?.error || syncError,
    lost: !starting && !player.video(),
    ready: sync?.ready,
    position: sync?.position,
  };
}
export type PairStatus = ReturnType<typeof pairStatus>;

async function pairing(request: PairAction) {
  switch (request.action) {
    case 'trace': return {...pairStatus(), trace};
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
