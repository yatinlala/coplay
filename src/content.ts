import { Peer } from './transport/peer';
import { peacockPlayer } from './adapters/peacock-player';
import { synchronize } from './sync/engine';
import type { Clock } from './sync/contracts';
import { decode } from './transport/bundle';
import { peacock as player } from './adapters/peacock';
import { diagnostics } from './diagnostics';

const probe = diagnostics(player);
export type Status = ReturnType<typeof probe.status>;
export type Action = 'status' | 'start' | 'stop' | 'export' | 'play' | 'pause' | 'seek';

export type PairAction = { action: 'inspect' | 'disconnect' | 'sync' }
  | { action: 'create' | 'join'; localOnly: boolean; text: string }
  | { action: 'accept'; text: string };
let peer: Peer | undefined;
let engine: ReturnType<typeof synchronize> | undefined;
let starting = false;
let syncError = '';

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
  const last = engine?.status();
  const resume = last && ['Closed', 'Disconnected'].includes(last.error) ? last.desired : undefined;
  engine = undefined;
  try {
    const next = await peacockPlayer();
    if (current.status().phase !== 'connected') return next.close();
    // The adapter seeks after ads, so it must not outlive the engine.
    const player = {...next, onIntent(listener: Parameters<typeof next.onIntent>[0]) {
      const unlisten = next.onIntent(listener);
      return () => { unlisten(); next.close(); };
    }};
    engine = synchronize(role, player, current.transport(), clock, resume);
  } catch (error) {
    syncError = (error as Error).message;
  } finally {
    starting = false;
  }
}

function pairStatus() {
  const sync = engine?.status();
  return {
    ...(peer?.status() ?? {phase: 'idle' as const}),
    ad: sync?.localAd ? (sync.playing ? 'local' : 'held') : sync?.peerAd ? 'peer' : '',
    sync: starting ? 'starting' : sync?.mode ?? 'stopped',
    syncError: sync?.error || syncError,
  };
}
export type PairStatus = ReturnType<typeof pairStatus>;

async function pairing(request: PairAction) {
  switch (request.action) {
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
      engine?.close();
      peer.requestSync();
      peer.onsync?.();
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
