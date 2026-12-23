import type { Clock, Player } from '../sync/contracts.ts';
import { synchronize } from '../sync/engine.ts';
import { decode, type Bundle } from '../transport/bundle.ts';
import { Peer, type Relay } from '../transport/peer.ts';
import { report } from '../diagnostics/report.ts';
import { describe } from './status.ts';

export type PairAction = { action: 'inspect' | 'disconnect' | 'sync' | 'trace' | 'report' }
  | { action: 'create' | 'join'; localOnly: boolean; relay?: Relay; text: string }
  | { action: 'accept'; text: string };

interface Source {
  video(): unknown;
  contentId(): string;
  ready(): boolean;
  attach(signal: AbortSignal): Promise<Player & {close(): void}>;
  unexplainedPause(): number;
  trace: string[];
}

const clock: Clock = {
  now: () => performance.now(),
  after(ms, callback) {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  },
};

// Each connection owns its startup, engine and detection of replaced players. A
// delayed attachment can never overwrite the engine or errors of a later party.
function session(source: Source, localOnly: boolean, invite?: Bundle, relay?: Relay) {
  const peer = new Peer(localOnly, relay);
  const lifetime = new AbortController();
  const {signal} = lifetime;
  let engine: ReturnType<typeof synchronize> | undefined;
  let starting = false;
  let syncError = '';
  let interrupted = false;
  let used: {video: unknown; content: string} | undefined;

  async function start() {
    if (signal.aborted || starting || (engine && engine.status().mode !== 'stopped')) return;
    starting = true;
    syncError = '';
    const before = engine?.status().desired;
    engine = undefined;
    try {
      // A party may start on a menu or during an opening ad.
      for (let tries = 0; !signal.aborted;) {
        if (!source.ready()) {
          await new Promise(resolve => setTimeout(resolve, 500));
          continue;
        }
        const video = source.video();
        const content = source.contentId();
        let player;
        try { player = await source.attach(signal); }
        catch (error) {
          if (!signal.aborted && source.ready() && ++tries >= 3) throw error;
          continue;
        }
        if (signal.aborted) return player.close();
        if (video !== source.video() || content !== source.contentId()) {
          player.close();
          continue;
        }
        // A replacement player starts automatically even if the party was paused.
        const replaced = used && used.video !== video && used.content === content;
        const resume = replaced || before ? before : undefined;
        used = {video, content};
        engine = synchronize(invite ? 'guest' : 'host', player, peer.transport(), clock, resume);
        if (interrupted) engine.play();
        interrupted = false;
        return;
      }
    } catch (error) {
      syncError = (error as Error).message;
      used = {video: source.video(), content: source.contentId()};
    } finally {
      starting = false;
    }
  }

  function resync() {
    if (peer.status().phase !== 'connected') throw new Error('Not connected');
    engine?.close();
    peer.requestSync();
    void start();
  }

  const monitor = setInterval(() => {
    if (starting || !used) return;
    const replaced = source.video() !== used.video;
    if (replaced && clock.now() - source.unexplainedPause() < 5000) interrupted = true;
    if (source.ready() && (replaced || source.contentId() !== used.content)) resync();
  }, 1000);

  peer.onclose = () => { clearInterval(monitor); lifetime.abort(); };
  peer.onreturn = () => { if (engine?.status().mode === 'stopped') resync(); };
  peer.onsync = start;
  peer.start(invite).catch(error => peer.close(error.message));
  return {peer, resync, snapshot: () => ({starting, syncError, sync: engine?.status()})};
}

type Session = ReturnType<typeof session>;
function state(source: Source, current?: Session) {
  const {starting, syncError, sync} = current?.snapshot() ?? {starting: false, syncError: ''};
  return {
    ...(current?.peer.status() ?? {phase: 'idle' as const}),
    ad: sync?.localAd ? (sync.playing ? 'local' : 'held') : sync?.peerAd ? 'peer' : '',
    sync: starting ? 'starting' : sync?.mode ?? 'stopped',
    syncError: sync?.error || syncError,
    lost: !starting && !source.video(),
    ready: sync?.ready,
    position: sync?.position,
  };
}
export type State = ReturnType<typeof state>;

export function createParty(source: Source) {
  let current: Session | undefined;
  function status() {
    const snapshot = state(source, current);
    return {...snapshot, text: describe(snapshot)};
  }
  function close(reason?: string) {
    current?.peer.close(reason);
    current = undefined;
  }
  async function handle(request: PairAction) {
    switch (request.action) {
      case 'trace': return {...status(), trace: source.trace};
      case 'report': return report({...status(), ...current?.snapshot().sync}, source.trace);
      case 'inspect': break;
      case 'disconnect': close(); break;
      case 'create':
      case 'join': {
        const invite = request.action === 'join' ? await decode(request.text, 'offer', !!request.relay) : undefined;
        if (current && current.peer.status().phase !== 'closed') throw new Error('Already pairing');
        current = session(source, request.localOnly, invite, request.relay);
        break;
      }
      case 'accept':
        if (!current) throw new Error('No active invitation');
        await current.peer.accept(request.text);
        break;
      case 'sync':
        if (!current) throw new Error('Not connected');
        current.resync();
        break;
      default:
        request satisfies never;
        throw new Error('Unknown pairing request');
    }
    return status();
  }
  return {status, handle, close};
}
export type PairStatus = ReturnType<ReturnType<typeof createParty>['status']>;
