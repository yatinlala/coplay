import type { Clock, Intent, Player, Transport } from './contracts.ts';
import { decode, type Message } from './protocol.ts';
import { Timing } from './timing.ts';

const tolerance = 0.15;
const timeout = 12000;
type Mode = 'calibrating' | 'waiting' | 'preparing' | 'scheduled' | 'playing' | 'paused' | 'stopped';

export function synchronize(role: 'host' | 'guest', player: Player, link: Transport, clock: Clock) {
  const host = role === 'host';
  const initial = player.read();
  const timing = new Timing();
  let mode: Mode = 'calibrating';
  let error = '';
  let rev = 0;
  let seq = 0;
  let target = initial.position;
  let desired = initial.playing;
  let calibrated = false;
  let localReady = false;
  let guestReady = false;
  let lead = 300;
  let deadline = clock.now() + timeout;
  let nextUpdate = clock.now();
  let lastSnapshot = -Infinity;
  let outstanding: number | undefined;
  let drift = 0;
  let corrected = false;
  let cancelStart: (() => void) | undefined;
  let cancelTick: (() => void) | undefined;

  function send(message: Message) {
    link.send(JSON.stringify({version: 1, session: link.session, content: initial.contentId, ack: seq, message}));
  }

  function stop(reason: string, notify = true) {
    if (mode === 'stopped') return;
    mode = 'stopped';
    error = reason;
    cancelStart?.();
    cancelTick?.();
    unsubscribe();
    unlisten();
    const state = player.read();
    if (state.phase === 'content' && state.contentId === initial.contentId) player.pause();
    if (notify) send({kind: 'stop'});
  }

  function safe() {
    if (mode === 'stopped') return false;
    const state = player.read();
    if (state.phase === 'content' && state.contentId === initial.contentId) return true;
    stop('Content changed or unavailable');
    return false;
  }

  function hold() {
    cancelStart?.();
    deadline = clock.now() + timeout;
    drift = 0;
    corrected = false;
    if (player.read().playing) player.pause();
  }

  function positionAt(position: number) {
    if (Math.abs(player.read().position - position) > tolerance) player.seek(position);
  }

  function pause(position: number) {
    hold();
    mode = 'paused';
    desired = false;
    positionAt(position);
    if (host) send({kind: 'pause', rev, position});
  }

  function prepare(position: number, play: boolean) {
    hold();
    mode = 'preparing';
    localReady = guestReady = false;
    target = position;
    desired = play;
    positionAt(target);
    if (host) send({kind: 'prepare', rev, position, play});
  }

  function schedule(at: number) {
    mode = 'scheduled';
    const scheduled = rev;
    cancelStart = clock.after(Math.max(0, at - timing.offset - clock.now()), () => {
      if (scheduled !== rev || mode !== 'scheduled' || !safe()) return;
      mode = 'playing';
      player.play().catch(() => {
        if (scheduled === rev && mode === 'playing') stop('Playback blocked; check autoplay permission');
      });
    });
  }

  function command(intent: Intent) {
    rev++;
    const position = intent.action === 'seek' ? intent.position : player.read().position;
    if (intent.action === 'pause') pause(position);
    else prepare(position, intent.action === 'play' || desired);
  }

  function local(intent: Intent) {
    if (!safe()) return;
    if (host) command(intent);
    else {
      hold();
      mode = 'waiting';
      send({kind: 'intent', seq: ++seq, intent});
    }
  }

  function correct(snapshot: Extract<Message, {kind: 'snapshot'}>) {
    if (snapshot.rev !== rev || snapshot.at <= lastSnapshot ||
        (mode !== 'playing' && mode !== 'paused')) return;
    lastSnapshot = snapshot.at;
    const state = player.read();
    if (!state.ready) return;
    const age = clock.now() + timing.offset - snapshot.at;
    const expected = snapshot.position + (snapshot.playing ? Math.max(0, age) / 1000 : 0);
    const delta = expected - state.position;
    if (Math.abs(delta) <= tolerance) {
      drift = 0;
      corrected = false;
      return;
    }
    if (Math.abs(delta) <= 0.5 && drift * delta <= 0) {
      drift = delta;
      return;
    }
    // A slow local seek can itself introduce drift. Don't chase a moving target.
    if (corrected) {
      hold();
      mode = 'waiting';
      send({kind: 'resync', rev});
    } else {
      player.seek(expected);
      corrected = true;
      drift = 0;
    }
  }

  function receive(text: string) {
    const now = clock.now();
    if (!safe()) return;
    let packet;
    try { packet = decode(text, link.session, initial.contentId, role); }
    catch { return stop('Invalid session, content or message'); }
    const m = packet.message;
    // A host response already in flight must not revive a start the guest cancelled.
    if (!host && packet.ack < seq && m.kind !== 'pong' && m.kind !== 'stop') return;
    switch (m.kind) {
      case 'stop': return stop('Peer stopped', false);
      case 'ping': return send({kind: 'pong', t0: m.t0, t1: now, t2: clock.now()});
      case 'pong':
        if (m.t0 !== outstanding) return;
        outstanding = undefined;
        if (timing.sample(m.t0, m.t1, m.t2, now)) {
          calibrated = true;
          send({kind: 'quality', rtt: timing.rtt, jitter: timing.jitter});
        }
        return;
      case 'quality':
        calibrated = true;
        lead = Math.min(1500, Math.max(200, m.rtt + 3 * m.jitter + 100));
        if (mode === 'calibrating') { rev++; prepare(target, desired); }
        return;
      case 'intent':
        if (m.seq <= seq) return;
        seq = m.seq;
        return command(m.intent);
      case 'resync':
        if (m.rev === rev && (mode === 'playing' || mode === 'paused')) {
          rev++;
          prepare(player.read().position, desired);
        }
        return;
      case 'ready':
        if (m.rev === rev && mode === 'preparing') guestReady = true;
        return;
      case 'prepare':
        if (m.rev <= rev) return;
        rev = m.rev;
        return prepare(m.position, m.play);
      case 'pause':
        if (m.rev < rev || (m.rev === rev && (mode !== 'preparing' || desired))) return;
        rev = m.rev;
        return pause(m.position);
      case 'start':
        if (m.rev === rev && mode === 'preparing' && desired && localReady) schedule(m.at);
        return;
      case 'snapshot': return correct(m);
    }
  }

  function tick() {
    if (!safe()) return;
    const now = clock.now();
    const state = player.read();
    if (mode === 'preparing' && calibrated && state.ready && Math.abs(state.position - target) <= tolerance) {
      if (!host && !localReady) send({kind: 'ready', rev});
      localReady = true;
      if (host && guestReady) {
        if (desired) {
          send({kind: 'start', rev, at: now + lead});
          schedule(now + lead);
        } else pause(target);
      }
    }
    if (mode === 'paused' || (mode === 'playing' && state.ready && state.playing)) deadline = now + timeout;
    if (now >= deadline) return stop('Timed out waiting for playback');
    if (now >= nextUpdate) {
      nextUpdate = now + 2000;
      if (!host) {
        outstanding = now;
        send({kind: 'ping', t0: now});
      } else if ((mode === 'playing' && state.ready && state.playing) || mode === 'paused') {
        send({kind: 'snapshot', rev, at: now, position: state.position, playing: mode === 'playing'});
      }
    }
    cancelTick = clock.after(50, tick);
  }

  const unsubscribe = link.subscribe(receive, () => stop('Disconnected', false));
  const unlisten = player.onIntent(local);
  if (safe()) { hold(); tick(); }
  return {
    status: () => ({mode, rev, error, offset: timing.offset, rtt: timing.rtt, jitter: timing.jitter}),
    close: () => stop('Closed'),
  };
}
