import type { Clock } from '../sync/contracts.ts';
import { events, note } from '../diagnostics/report.ts';
import { decode } from '../transport/bundle.ts';
import { Peer, type Relay } from '../transport/peer.ts';
import type { Committed, HubMessage, PartyRequest, PartyState, Port, TabMessage } from './link.ts';

// The time after which a party ends if no page takes it over.
const absence = 4 * 60_000;

interface Party {
  peer: Peer;
  role: 'host' | 'guest';
  tab: number;
  port?: Port<HubMessage>;
  committed?: Committed;
  cancelExpiry?: () => void;
}

// Owns the connections of all tabs. Each tab has at most one party, which keeps its tab ID when
// the page reloads. `tabExists` distinguishes a closed tab from a page that is still loading.
export function createHub(tabExists: (tab: number) => Promise<boolean>, version: string, clock: Clock) {
  const parties = new Map<number, Party>();
  const closed = (party: Party) => party.peer.status().phase === 'closed';

  function state(party: Party): PartyState {
    const {peer, role, committed} = party;
    return {...peer.status(), role, session: peer.session, run: peer.run, committed};
  }

  function post(party: Party, message: HubMessage) { party.port?.postMessage(message); }

  function create(tab: number, port: Port<HubMessage>, localOnly: boolean, relay?: Relay, invite?: Awaited<ReturnType<typeof decode>>) {
    const peer = new Peer(localOnly, version, relay);
    const party: Party = {peer, role: invite ? 'guest' : 'host', tab, port};
    parties.set(tab, party);
    peer.onstatus = () => post(party, {kind: 'status', party: state(party)});
    peer.onsync = () => post(party, {kind: 'start', party: state(party)});
    peer.onreturn = () => post(party, {kind: 'return'});
    peer.onreceive = (run, text) => post(party, {kind: 'receive', run, text});
    peer.start(invite).catch(error => peer.close(error.message));
  }

  // The page of a party is gone. The other side restarts its engine, which pauses its player
  // and then waits for the engine of the next page.
  function leave(party: Party) {
    party.port = undefined;
    if (closed(party)) {
      parties.delete(party.tab);
      return;
    }
    note('page gone');
    party.peer.requestSync();
    party.cancelExpiry = clock.after(absence, () => {
      party.peer.close('The Peacock tab was closed');
      parties.delete(party.tab);
    });
  }

  function attach(party: Party, port: Port<HubMessage>) {
    party.cancelExpiry?.();
    party.port = port;
    note('page attached');
    post(party, {kind: party.peer.status().phase === 'connected' ? 'start' : 'status', party: state(party)});
  }

  async function handle(tab: number, port: Port<HubMessage>, request: PartyRequest) {
    const party = parties.get(tab);
    switch (request.action) {
      case 'create':
      case 'join': {
        const invite = request.action === 'join' ? await decode(request.text, 'offer', version, !!request.relay) : undefined;
        const current = parties.get(tab);
        if (current && !closed(current)) throw new Error('Already pairing');
        create(tab, port, request.localOnly, request.relay, invite);
        break;
      }
      case 'accept':
        if (!party) throw new Error('No active invitation');
        await party.peer.accept(request.text);
        break;
      case 'disconnect':
        parties.delete(tab);
        party?.peer.close();
        break;
      case 'events': break;
      default:
        request satisfies never;
        throw new Error('Unknown pairing request');
    }
  }

  function connect(tab: number, port: Port<HubMessage>) {
    let open = true;
    port.onMessage.addListener((message: TabMessage) => {
      const party = parties.get(tab);
      const own = party?.port === port;
      switch (message.kind) {
        case 'request': {
          const {id, request} = message;
          const reply = (failure?: string) => {
            if (!open) return;
            const current = parties.get(tab);
            port.postMessage({kind: 'reply', id, failure, party: current && state(current), ...(request.action === 'events' && {events})});
          };
          handle(tab, port, request).then(() => reply(), error => reply(error.message));
          return;
        }
        case 'send':
          if (own) party.peer.send(message.run, message.text);
          return;
        case 'sync':
          if (own && party.peer.requestSync()) post(party, {kind: 'start', party: state(party)});
          return;
        case 'save':
          if (own) party.committed = message.committed;
          return;
        default: message satisfies never;
      }
    });
    port.onDisconnect.addListener(() => {
      open = false;
      const party = parties.get(tab);
      if (party?.port === port) leave(party);
    });
    // Chrome can report the new page before it reports that the previous page is gone.
    const previous = parties.get(tab);
    if (previous?.port) leave(previous);
    const party = parties.get(tab);
    if (party) return attach(party, port);
    port.postMessage({kind: 'status'});
    void adopt();

    // Continues the party of a tab that was closed.
    async function adopt() {
      for (const party of [...parties.values()].reverse()) {
        if (party.port || await tabExists(party.tab)) continue;
        // The state can change while the request is pending.
        if (!open || parties.has(tab)) return;
        if (party.port || parties.get(party.tab) !== party || closed(party)) continue;
        parties.delete(party.tab);
        party.tab = tab;
        parties.set(tab, party);
        return attach(party, port);
      }
    }
  }
  return {connect};
}
