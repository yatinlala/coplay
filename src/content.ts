import { Peer } from './transport/peer';
import { decode } from './transport/bundle';
import { peacock as player } from './adapters/peacock';
import { diagnostics } from './diagnostics';

const probe = diagnostics(player);
export type Status = ReturnType<typeof probe.status>;
export type Action = 'status' | 'start' | 'stop' | 'export' | 'play' | 'pause' | 'seek';

export type PairAction = { action: 'inspect' | 'disconnect' }
  | { action: 'create' | 'join'; localOnly: boolean; text: string }
  | { action: 'accept'; text: string };
let peer: Peer | undefined;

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
      next.start(invite).catch(error => next.close(error.message));
      break;
    }
    case 'accept':
      if (!peer) throw new Error('No active invitation');
      await peer.accept(request.text);
      break;
    default: throw new Error('Unknown pairing request');
  }
  return peer?.status() ?? {phase: 'idle'};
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
