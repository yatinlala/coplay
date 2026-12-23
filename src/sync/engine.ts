import type { Clock, Intent, Player, Transport } from './contracts.ts';
import { decode, type Message } from './protocol.ts';
import { Timing, maxRoundTrip } from './timing.ts';

const tolerance = 0.15;
// The tolerance is stricter while paused, because a larger error would require a
// correction after playback resumes.
const aligned = 0.05;
// The smallest drift to correct during playback, in addition to network jitter.
const noise = 0.06;
const timeout = 60000; // A slow connection can stall a video for a long time.
const adTimeout = 600000;
// Both players usually reach the same break at slightly different times. The later
// player continues into the break, so that both ads play at the same time instead of
// consecutively.
const adGrace = 2000;
type Mode = 'calibrating' | 'waiting' | 'preparing' | 'scheduled' | 'playing' | 'paused' | 'stopped';

export function synchronize(role: 'host' | 'guest', player: Player, link: Transport, clock: Clock,
    resume?: boolean, restored?: number) {
  const host = role === 'host';
  const initial = player.read();
  const timing = new Timing();
  let mode: Mode = 'calibrating';
  let error = '';
  let rev = 0;
  let seq = 0;
  // After a reload, the position of the previous page takes precedence over the new player.
  let target = restored ?? initial.position;
  let desired = resume ?? initial.playing;
  let calibrated = false;
  let astray = 0; // the time since which a placed player has been at another position
  let chosen = false; // A seek selected the target, so an ad must not change it.
  let localReady = false;
  let localAd = false;
  let peerAd = false;
  let adDeadline = 0;
  let placed = false;
  let started = false;
  let reached = 0; // the last known position during playback
  let graceEnd: number | undefined;
  let guestReady = false;
  let lead = 300;
  let deadline = clock.now() + timeout;
  let smooth = clock.now(); // the last time at which playback was not stalled
  let nextUpdate = clock.now();
  let lastSnapshot = -Infinity;
  const outstanding = new Set<number>();
  let drift = 0;
  let corrected = false;
  let heard = false;
  const early: Message[] = [];
  let cancelStart: (() => void) | undefined;
  let cancelTick: (() => void) | undefined;

  function send(message: Message) {
    // The other engine may start later and would miss this message.
    if (!heard && message.kind !== 'ping' && message.kind !== 'stop') { early.push(message); return; }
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

  // An exception must not silently stop the tick loop or leave a command incomplete.
  function guard(run: () => void) {
    try { run(); } catch (reason) { stop(`Player failed: ${(reason as Error).message}`); }
  }

  function safe() {
    if (mode === 'stopped') return false;
    const state = player.read();
    if (state.contentId === initial.contentId) return true;
    stop('Content changed');
    return false;
  }

  function hold() {
    cancelStart?.();
    deadline = clock.now() + timeout;
    drift = 0;
    corrected = false;
    const state = player.read();
    if (state.phase === 'content' && state.playing && !(graceEnd !== undefined && clock.now() < graceEnd)) player.pause();
  }

  function positionAt(position: number, running: boolean) {
    const state = player.read();
    if (state.phase !== 'content') return false;
    if (Math.abs(state.position - position) > aligned) player.cue(position, running);
    else if (state.playing) player.pause();
    return true;
  }

  function pause(position: number) {
    if (host && (localAd || peerAd)) return prepare(position, false);
    graceEnd = undefined;
    hold();
    mode = 'paused';
    desired = false;
    target = position;
    placed = positionAt(position, false);
    if (host) send({kind: 'pause', rev, position});
  }

  function prepare(position: number, play: boolean, grace = false) {
    cancelStart?.();
    deadline = clock.now() + timeout;
    drift = 0;
    corrected = false;
    graceEnd = grace ? clock.now() + adGrace : undefined;
    placed = false;
    mode = 'preparing';
    astray = clock.now();
    localReady = guestReady = false;
    target = position;
    desired = play;
    place();
    if (host) send({kind: 'prepare', rev, position, play, grace});
  }

  function place() {
    if (placed || (graceEnd !== undefined && clock.now() < graceEnd)) return;
    // After the grace period, only wait. The end of the ad produces a new target.
    if (graceEnd !== undefined) {
      const state = player.read();
      if (state.phase !== 'content') return;
      if (state.playing) player.pause();
      placed = true;
    } else placed = positionAt(target, desired);
  }

  // Never control a player during its ad. Pause the other player, and restart from
  // the latest position after each ad ends, so that neither player returns to a
  // position before the break.
  function adChanged(on: boolean, position: number) {
    if (on) {
      adDeadline = clock.now() + adTimeout;
      localReady = guestReady = false;
    }
    // An ad that a cue reached during a pause leaves the player running.
    if (!on && mode === 'paused') placed = false;
    if (!host) return;
    if (mode === 'calibrating') { if (restored === undefined) target = Math.max(target, position); }
    else if (!on) { rev++; prepare(chosen ? target : Math.max(target, position), desired); }
    else if (mode !== 'preparing') { rev++; chosen = false; prepare(position, desired, true); }
  }

  function schedule(at: number) {
    mode = 'scheduled';
    const scheduled = rev;
    cancelStart = clock.after(Math.max(0, at - timing.offset - clock.now()), () => guard(() => {
      if (scheduled !== rev || mode !== 'scheduled' || !safe()) return;
      mode = 'playing';
      reached = target;
      started = false;
      begin();
    }));
  }

  // tick() retries this if the player state is briefly unknown at the start time.
  function begin() {
    if (player.read().phase !== 'content') return;
    started = true;
    const current = rev;
    player.play().catch(() => {
      if (current === rev && mode === 'playing') stop('Playback blocked; check autoplay permission');
    });
  }

  function command(intent: Intent) {
    rev++;
    // Select one reachable destination before either side starts to prepare.
    const state = player.read();
    const position = intent.action === 'seek' ? Math.min(intent.position, state.seekLimit ?? Infinity)
      : localAd || peerAd ? target : state.position;
    if (intent.action === 'seek') chosen = true;
    else if (!localAd && !peerAd) chosen = false;
    if (intent.action === 'pause') pause(position);
    else prepare(position, intent.action === 'play' || desired);
  }

  function local(intent: Intent) {
    if (!safe()) return;
    if (host) command(intent);
    else {
      graceEnd = undefined;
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
    if (!state.ready || state.phase !== 'content') return;
    const age = clock.now() + timing.offset - snapshot.at;
    // After an outage, queued snapshots describe playback before the stall. Wait for
    // a recent snapshot instead of seeking to an extrapolated position.
    if (snapshot.playing && age > Math.max(500, timing.rtt)) return;
    const expected = snapshot.position + (snapshot.playing ? Math.max(0, age) / 1000 : 0);
    const delta = expected - state.position;
    // A seek takes about as much time as it recovers. Correct small errors by
    // changing the speed, after two snapshots confirm the error.
    const allowed = mode === 'playing' ? noise + timing.jitter / 1000 : tolerance;
    if (Math.abs(delta) <= allowed) {
      drift = 0;
      corrected = false;
      return;
    }
    if (Math.abs(delta) <= 0.5 && drift * delta <= 0) {
      drift = delta;
      return;
    }
    if (Math.abs(delta) <= 0.5 && mode === 'playing') {
      corrected = false;
      if (state.playing) player.adjust(delta);
      return;
    }
    // A slow local seek can itself introduce drift. Request a shared restart instead
    // of seeking repeatedly to a moving target.
    if (corrected) {
      hold();
      mode = 'waiting';
      send({kind: 'resync', rev});
    } else {
      // A seek of a paused player would leave an ad before the target paused.
      if (mode === 'paused') player.cue(expected, false); else player.seek(expected);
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
    if (!heard) {
      heard = true;
      early.splice(0).forEach(send);
    }
    // A host message sent before the host received the guest's latest intent must
    // not restore a start that the guest cancelled.
    if (!host && packet.ack < seq && !['pong', 'stop', 'ad'].includes(m.kind)) return;
    switch (m.kind) {
      case 'stop': return stop('Peer stopped', false);
      case 'ad':
        peerAd = m.on;
        return adChanged(m.on, m.position);
      case 'ping': return send({kind: 'pong', t0: m.t0, t1: now, t2: clock.now()});
      case 'pong':
        if (!outstanding.delete(m.t0)) return;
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
        if (m.rev === rev && (mode === 'playing' || mode === 'paused') && player.read().phase === 'content') {
          rev++;
          prepare(player.read().position, desired);
        }
        return;
      case 'ready':
        if (m.rev === rev && mode === 'preparing' && !peerAd) guestReady = true;
        return;
      case 'prepare':
        if (m.rev <= rev) return;
        rev = m.rev;
        return prepare(m.position, m.play, m.grace);
      case 'pause':
        if (m.rev < rev || (m.rev === rev && (mode !== 'preparing' || desired))) return;
        rev = m.rev;
        return pause(m.position);
      case 'start':
        if (m.rev === rev && mode === 'preparing' && desired && localReady) schedule(m.at);
        return;
      case 'snapshot': return correct(m);
      default: m satisfies never;
    }
  }

  function tick() {
    if (!safe()) return;
    const now = clock.now();
    const ad = player.read().phase === 'ad';
    if (ad !== localAd) {
      localAd = ad;
      const { position } = player.read();
      send({kind: 'ad', on: ad, position});
      adChanged(ad, position);
    }
    // After a reload, the position is known before the other player is available, which can take
    // the length of an ad. Watch the ads before that position now instead of afterwards.
    if (mode === 'calibrating' && restored !== undefined && !placed) placed = positionAt(target, desired);
    if (mode === 'preparing') {
      const settled = placed && graceEnd === undefined && !ad && player.read();
      if (!settled || settled.phase !== 'content' || !settled.ready || Math.abs(settled.position - target) <= tolerance) astray = now;
      // The seek ended at another position. Repeat it, or both players would wait until
      // the timeout.
      else if (now - astray > 2000) {
        astray = now;
        placed = false;
      }
      if (ad) placed = false;
      else place();
    } else if (mode === 'paused' && !placed) placed = positionAt(target, false);
    else if (mode === 'playing' && !started) begin();
    let state = player.read();
    const content = state.phase === 'content';
    // A player that failed can report position 0.
    if (mode === 'playing' && state.phase !== 'unknown') reached = state.position;
    // The local video is buffering. Make the other player wait, then continue from
    // this position.
    if (mode !== 'playing' || !started || !content || state.ready) smooth = now;
    else if (now - smooth > 2000) {
      smooth = now;
      local({action: 'seek', position: state.position});
      state = player.read();
    }
    if (mode === 'preparing' && calibrated && content && placed && !localAd && !peerAd
        && state.ready && !state.playing && Math.abs(state.position - target) <= tolerance) {
      if (!host && !localReady) send({kind: 'ready', rev});
      localReady = true;
      if (host && guestReady) {
        if (desired) {
          send({kind: 'start', rev, at: now + lead});
          schedule(now + lead);
        } else pause(target);
      }
    }
    if ((content && (mode === 'paused' || (mode === 'playing' && state.ready && state.playing)))
        || ((localAd || peerAd) && now < adDeadline)
        || !heard) deadline = now + timeout;
    if (now >= deadline) return stop('Timed out waiting for playback');
    if (now >= nextUpdate) {
      nextUpdate = now + 2000;
      if (!host) {
        // A reply can take longer than one sampling interval. The initial ping can
        // also be lost while the other player is still attaching.
        for (const t of outstanding) if (now - t > maxRoundTrip) outstanding.delete(t);
        outstanding.add(now);
        send({kind: 'ping', t0: now});
      } else if (content && ((mode === 'playing' && state.ready && state.playing) || mode === 'paused')) {
        send({kind: 'snapshot', rev, at: now, position: state.position, playing: mode === 'playing'});
      }
    }
    cancelTick = clock.after(50, () => guard(tick));
  }

  const unsubscribe = link.subscribe(text => guard(() => receive(text)), () => stop('Disconnected', false));
  const unlisten = player.onIntent(intent => guard(() => local(intent)));
  guard(() => { if (safe()) { hold(); tick(); } });
  return {
    status() {
      const {playing, position} = player.read();
      return {mode, rev, desired, playing, position, committed: mode === 'playing' ? reached : target, localAd, peerAd, ready: localReady,
        error, offset: timing.offset, rtt: timing.rtt, jitter: timing.jitter};
    },
    play: () => guard(() => local({action: 'play'})),
    close: () => stop('Closed'),
  };
}
