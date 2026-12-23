import type { Intent } from './contracts.ts';

type GuestMessage =
  | { kind: 'ping'; t0: number }
  | { kind: 'quality'; rtt: number; jitter: number }
  | { kind: 'intent'; seq: number; intent: Intent }
  | { kind: 'ready' | 'resync'; rev: number };

type HostMessage =
  | { kind: 'pong'; t0: number; t1: number; t2: number }
  | { kind: 'prepare'; rev: number; position: number; play: boolean; grace: boolean }
  | { kind: 'start'; rev: number; at: number }
  | { kind: 'pause'; rev: number; position: number }
  | { kind: 'snapshot'; rev: number; position: number; at: number; playing: boolean };

export type Message = HostMessage | GuestMessage | { kind: 'stop' }
  | { kind: 'ad'; on: boolean; position: number };

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const time = (n: unknown) => finite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER;
const nonnegative = (n: unknown) => finite(n) && n >= 0 && n <= 1e7;
const counter = (n: number) => Number.isSafeInteger(n) && n > 0;

function valid(m: Message, receiver: 'host' | 'guest') {
  switch (m?.kind) {
    case 'stop': return true;
    case 'ad': return typeof m.on === 'boolean' && nonnegative(m.position);
    case 'ping': return receiver === 'host' && time(m.t0);
    case 'quality': return receiver === 'host' && nonnegative(m.rtt) && nonnegative(m.jitter);
    case 'intent': {
      const i = m.intent;
      return receiver === 'host' && counter(m.seq) && (i?.action === 'play' || i?.action === 'pause'
        || (i?.action === 'seek' && nonnegative(i.position)));
    }
    case 'resync':
    case 'ready': return receiver === 'host' && counter(m.rev);
    case 'pong': return receiver === 'guest' && time(m.t0) && time(m.t1) && time(m.t2) && m.t2 >= m.t1;
    case 'prepare': return receiver === 'guest' && counter(m.rev) && nonnegative(m.position) && typeof m.play === 'boolean'
      && typeof m.grace === 'boolean';
    case 'start': return receiver === 'guest' && counter(m.rev) && time(m.at);
    case 'pause': return receiver === 'guest' && counter(m.rev) && nonnegative(m.position);
    case 'snapshot': return receiver === 'guest' && counter(m.rev) && time(m.at)
      && nonnegative(m.position) && typeof m.playing === 'boolean';
    default:
      m satisfies never;
      return false;
  }
}

export function decode(text: string, session: string, content: string, receiver: 'host' | 'guest'): {message: Message; ack: number} {
  if (typeof text !== 'string' || text.length > 2048) throw new Error('Invalid sync message size');
  const packet = JSON.parse(text);
  if (packet?.version !== 1 || packet.session !== session || packet.content !== content
      || !Number.isSafeInteger(packet.ack) || packet.ack < 0 || !valid(packet.message, receiver)) {
    throw new Error('Invalid sync message');
  }
  return packet;
}
