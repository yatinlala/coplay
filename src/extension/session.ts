import type { Player } from '../sync/contracts.ts';
import { synchronize } from '../sync/engine.ts';
import { report } from '../diagnostics/report.ts';
import { clock } from './clock.ts';
import type { Committed, HubMessage, PartyRequest, PartyState, Port, TabMessage } from './link.ts';
import { describe } from './status.ts';

export type PairAction = { action: 'inspect' | 'sync' | 'trace' | 'report' }
  | Exclude<PartyRequest, {action: 'events'}>;

interface Source {
  video(): unknown;
  contentId(): string;
  ready(): boolean;
  attach(signal: AbortSignal): Promise<Player & {close(): void}>;
  unexplainedPause(): number;
  keepAwake(): () => void; // Prevents slow timers while the page is hidden.
  trace: string[];
}

// Each connection owns its startup, engine and detection of replaced players. A
// delayed attachment can never overwrite the engine or errors of a later party.
// `party` returns the latest state, and `post` sends to the offscreen document.
function session(source: Source, id: string, party: () => PartyState | undefined, post: (message: TabMessage) => void) {
  const lifetime = new AbortController();
  const {signal} = lifetime;
  let engine: ReturnType<typeof synchronize> | undefined;
  let run = -1; // the run of the current engine
  let receive: ((text: string) => void) | undefined;
  let lost: (() => void) | undefined;
  let starting = false;
  let syncError = '';
  let interrupted = false;
  let used: {video: unknown; content: string} | undefined;
  let saved = '';
  let last: Committed | undefined; // the last committed state of this page
  // The state of the previous page. It applies until an engine of this page has started the party,
  // because the other page can reload as well before that.
  let previous: Committed | undefined = party()?.committed;

  async function start() {
    if (signal.aborted || starting || (engine && engine.status().mode !== 'stopped')) return;
    starting = true;
    syncError = '';
    if (engine && engine.status().rev > 0) previous = undefined;
    const before = engine ? engine.status().desired : previous?.playing;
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
        // Peacock can start a new player at another position, for example after an error page.
        if (used && used.video !== video) previous ??= last;
        const restored = previous?.content === content ? previous.position : undefined;
        const replaced = restored !== undefined || (used && used.video !== video && used.content === content);
        const resume = replaced || before ? before : undefined;
        used = {video, content};
        const current = party();
        if (!current) return player.close();
        run = current.run;
        engine = synchronize(current.role, player, {
          session: id,
          send: text => post({kind: 'send', run, text}),
          subscribe(next, disconnected) {
            receive = next;
            lost = disconnected;
            return () => { receive = lost = undefined; };
          },
        }, clock, resume, restored);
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
    if (party()?.phase !== 'connected') throw new Error('Not connected');
    engine?.close();
    post({kind: 'sync'});
  }

  // The next page restores this state if the page reloads. During calibration, the position is
  // that of the new player, which the party has not reached yet.
  function save() {
    const status = engine?.status();
    if (!status || !used || status.mode === 'stopped' || status.mode === 'calibrating') return;
    const committed = {content: used.content, playing: status.desired, position: status.committed};
    last = committed;
    const text = JSON.stringify(committed);
    if (text === saved) return;
    saved = text;
    post({kind: 'save', committed});
  }

  const release = source.keepAwake();
  const saver = setInterval(save, 250);
  const monitor = setInterval(() => {
    if (starting || !used || party()?.phase !== 'connected') return;
    const replaced = source.video() !== used.video;
    if (replaced && clock.now() - source.unexplainedPause() < 5000) interrupted = true;
    if (source.ready() && (replaced || source.contentId() !== used.content)) resync();
  }, 1000);

  return {
    id, resync, save,
    // Starts an engine for the current run. An engine of an earlier run ends first.
    restart() {
      if (run !== party()?.run) lost?.();
      void start();
    },
    returned() { if (engine?.status().mode === 'stopped') resync(); },
    receive(from: number, text: string) { if (from === run) receive?.(text); },
    dispose() {
      if (signal.aborted) return;
      release();
      clearInterval(saver);
      clearInterval(monitor);
      lifetime.abort();
      lost?.();
    },
    snapshot: () => ({starting, syncError, sync: engine?.status()}),
  };
}

type Session = ReturnType<typeof session>;
function state(source: Source, party?: PartyState, current?: Session) {
  const {starting, syncError, sync} = current?.snapshot() ?? {starting: false, syncError: ''};
  function connection({phase, code, path, relayed, rtt, away, error}: PartyState) {
    return {phase, code, path, relayed, rtt, away, error};
  }
  return {
    ...(party ? connection(party) : {phase: 'idle' as const}),
    ad: sync?.localAd ? (sync.playing ? 'local' : 'held') : sync?.peerAd ? 'peer' : '',
    sync: starting ? 'starting' : sync?.mode ?? 'stopped',
    syncError: sync?.error || syncError,
    lost: !starting && !source.video(),
    ready: sync?.ready,
    position: sync?.position,
  };
}
export type State = ReturnType<typeof state>;

// `open` connects to the offscreen document. It creates the document only if `create` is true.
export function createParty(source: Source, open: (create: boolean) => Promise<Port | undefined>) {
  let port: Port | undefined;
  let party: PartyState | undefined;
  let current: Session | undefined;
  let opening: Promise<void> | undefined;
  let count = 0;
  type Reply = Extract<HubMessage, {kind: 'reply'}>;
  const pending = new Map<number, (reply: Reply) => void>();

  function update(next: PartyState | undefined) {
    party = next;
    if (current && (current.id !== next?.session || next.phase === 'closed')) current.dispose();
    if (current?.id !== next?.session) current = undefined;
  }

  function receive(message: HubMessage) {
    switch (message.kind) {
      case 'reply':
        update(message.party);
        pending.get(message.id)?.(message);
        pending.delete(message.id);
        return;
      case 'status': return update(message.party);
      case 'start':
        update(message.party);
        current ??= session(source, message.party.session, () => party, post);
        return current.restart();
      case 'return': return current?.returned();
      case 'receive': return current?.receive(message.run, message.text);
      default: message satisfies never;
    }
  }

  function post(message: TabMessage) { port?.postMessage(message); }

  function detach(reason: string) {
    port = undefined;
    if (party) update({...party, phase: 'closed', code: '', away: false, error: reason});
    for (const [id, done] of pending) done({kind: 'reply', id, failure: reason});
    pending.clear();
  }

  async function connect(create: boolean) {
    while (opening) await opening;
    if (port) return;
    opening = open(create).then(next => {
      if (!next) return;
      port = next;
      next.onMessage.addListener(message => { if (port === next) receive(message); });
      // The page still runs, so the extension was reloaded or the offscreen document failed.
      next.onDisconnect.addListener(() => { if (port === next) detach('Coplay was restarted. Reload Peacock and pair again.'); });
    }).finally(() => { opening = undefined; });
    await opening;
  }

  async function request(action: PartyRequest) {
    await connect(action.action === 'create' || action.action === 'join');
    if (!port) return;
    const id = ++count;
    const reply = await new Promise<Reply>(done => {
      pending.set(id, done);
      post({kind: 'request', id, request: action});
    });
    if (reply.failure) throw new Error(reply.failure);
    return reply;
  }

  function status() {
    const snapshot = state(source, party, current);
    return {...snapshot, text: describe(snapshot)};
  }

  async function handle(action: PairAction) {
    switch (action.action) {
      case 'trace': return {...status(), trace: source.trace};
      case 'report': {
        const reply = await request({action: 'events'}).catch(() => undefined);
        return report({...status(), ...current?.snapshot().sync}, source.trace, reply?.events);
      }
      case 'inspect': break;
      case 'accept':
        // A page that just loaded may not be connected to its party yet.
        if (!await request(action)) throw new Error('No active invitation');
        break;
      case 'create':
      case 'join':
      case 'disconnect': await request(action); break;
      case 'sync':
        if (!current) throw new Error('Not connected');
        current.resync();
        break;
      default:
        action satisfies never;
        throw new Error('Unknown pairing request');
    }
    return status();
  }

  // Continue a party that a previous page started.
  void connect(false).catch(() => {});
  return {
    status, handle,
    save: () => current?.save(),
    // Replaces a port that Chrome closed without ending the page.
    reconnect() {
      current?.dispose();
      current = undefined;
      detach('Reconnecting');
      party = undefined;
      void connect(false).catch(() => {});
    },
  };
}
export type PairStatus = ReturnType<ReturnType<typeof createParty>['status']>;
