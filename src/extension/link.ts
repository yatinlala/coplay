import type { Peer, Relay } from '../transport/peer.ts';

// Messages between a Peacock tab and the hub in the offscreen document. The hub owns the
// connection, so that a party survives when the page reloads. The tab owns the engine and the
// player. A port preserves the order of messages.

export type PartyRequest =
  | { action: 'create' | 'join'; localOnly: boolean; relay?: Relay; text: string }
  | { action: 'accept'; text: string }
  | { action: 'disconnect' }
  | { action: 'events' };

// The state that a new page restores after a reload.
export interface Committed { content: string; playing: boolean; position: number }

export type PartyState = ReturnType<Peer['status']>
  & { role: 'host' | 'guest'; session: string; run: number; committed?: Committed };

export type TabMessage =
  | { kind: 'request'; id: number; request: PartyRequest }
  // `run` identifies the engine, so that messages of an earlier engine are discarded.
  | { kind: 'send'; run: number; text: string }
  | { kind: 'sync' }
  | { kind: 'save'; committed: Committed };

export type HubMessage =
  | { kind: 'reply'; id: number; party?: PartyState; events?: string[]; failure?: string }
  | { kind: 'status'; party?: PartyState }
  | { kind: 'start'; party: PartyState } // Start an engine for the current run.
  | { kind: 'return' } // The connection was restored after an interruption.
  | { kind: 'receive'; run: number; text: string };

// Messages from the offscreen document to its sandboxed frame. `port` identifies a page.
export type OffscreenMessage =
  | { kind: 'connect'; port: number; tab: number }
  | { kind: 'message'; port: number; message: TabMessage }
  | { kind: 'disconnect'; port: number }
  | { kind: 'exists'; id: number; exists: boolean };

// Messages from the sandboxed frame to the offscreen document.
export type FrameMessage =
  | { kind: 'loaded' }
  | { kind: 'message'; port: number; message: HubMessage }
  | { kind: 'tab'; id: number; tab: number };

export interface Port<Sent = TabMessage> {
  postMessage(message: Sent): void;
  onMessage: { addListener(listener: (message: any) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
}
