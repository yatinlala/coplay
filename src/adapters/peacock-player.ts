import type { Intent, Player } from '../sync/contracts.ts';
import { peacock } from './peacock.ts';
import { seekPeacock } from './peacock-seek.ts';

// What the adapter saw and did lately, for debugging. Times and positions only.
export const trace: string[] = [];
function note(what: string, ...numbers: (number | undefined)[]) {
  trace.push([Date.now() / 1000, ...numbers].map(n => n?.toFixed(2)).join(' ') + ' ' + what);
  if (trace.length > 2000) trace.splice(0, 500);
}

// When the video last paused without a click or key. That can be a headphone
// button, or Peacock taking the video down because of an error.
let unexplained = -Infinity;
export const unexplainedPause = () => unexplained;

const settle = 20000;
const speedup = 0.08;

// The same episode opens as /vod/_/<id> or /vod/GMO_.../<id>, depending on the
// link that was followed. Only the final ID identifies it.
export function contentId() {
  const id = location.pathname.match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?=\/?$)/i)?.[0];
  return id?.toLowerCase() ?? location.pathname;
}

// Is there content to synchronize, not an ad, a menu or a page still loading?
export function peacockReady() {
  const { countdown } = peacock.signals();
  const slider = document.querySelector<HTMLInputElement>('input[type="range"][data-testid="scrubber-bar"]');
  return !countdown && !!slider?.max && !slider.disabled && (peacock.video()?.readyState ?? 0) >= HTMLMediaElement.HAVE_FUTURE_DATA;
}

// Content position = raw video time - offset. Watched ads stay in raw time, so
// the offset depends on the segment. The scrubber shows whole seconds, resets to
// 0 after an ad and was then seen ~17 s wrong for ~19 s. Only trust it when a
// seek starts: raw time is then exactly the chosen second plus the offset.
export async function peacockPlayer(): Promise<Player & { close(): void }> {
  const found = peacock.video();
  if (!found || ui() === undefined) throw new Error('Open a Peacock video first, outside of ads');
  const video = found;
  let offset: number | undefined;
  let goal: { position: number; coarse: boolean; pause?: boolean; back?: number; tries?: number; at?: number;
    unsure?: { since: number; wait: number; from?: number; exact?: boolean }; user?: { from?: number; near?: number } } | undefined;
  let playing = !video.paused;
  // From the first sign of an ad until the offset is measured again.
  // `landing`: Peacock itself still has to seek to the target. `user`: to an
  // unknown one. `seen`, `gone`: the countdown appeared, and when it disappeared.
  let ad: { entry: number; began: number; landing?: boolean; user?: boolean; since?: number; gone?: number; stuck?: number; seen?: boolean; held?: boolean; settle: number } | undefined;
  let picked: { position: number; at: number } | undefined; // not yet followed by a seek
  let pressed = -Infinity;
  let last = 0;
  let before = video.currentTime; // raw time at the previous check or seek
  const offsets: number[] = [];
  let listener: ((intent: Intent) => void) | undefined;
  const tell = (intent: Intent) => {
    note('intent ' + intent.action, 'position' in intent ? intent.position : undefined);
    listener?.(intent);
  };

  function slider() {
    return document.querySelector<HTMLInputElement>('input[type="range"][data-testid="scrubber-bar"]');
  }

  function ui() {
    const input = slider();
    if (!input || input.disabled || !input.max || peacock.signals().countdown) return undefined;
    return input.valueAsNumber;
  }

  function content() {
    return Math.max(0, offset === undefined ? last : video.currentTime - offset);
  }

  // A commanded seek counts as done, or a new command would aim at its halfway point.
  function position() {
    const commanded = goal?.back === undefined ? goal?.unsure?.from ?? goal?.position : video.paused ? goal.user?.from : undefined;
    return commanded ?? content();
  }

  let restore: ReturnType<typeof setTimeout> | undefined;
  function normalSpeed() {
    clearTimeout(restore);
    if (restore !== undefined) video.playbackRate = 1;
    restore = undefined;
  }

  function setPlaying(next: boolean) {
    normalSpeed();
    playing = next;
    if (!next) video.pause();
  }

  // `settle`: how long to wait without a countdown before believing it's content.
  function enterAd(entry?: number, settle = 300) {
    note('ad (entry, settle)', entry, settle);
    normalSpeed();
    last = entry ?? position();
    offset = goal = undefined;
    ad = {entry: last, began: performance.now(), landing: settle > 300, held: settle === Infinity, settle: Math.min(settle, 5000)};
  }

  // A seek made while playing starts an unwatched ad up to a second before the
  // countdown appears, with the scrubber already on the target. Ads only ever
  // add raw time, so landing too early means an ad. Returns the settle time for
  // a suspected ad, or 0 for content.
  function suspect(target: number) {
    const next = video.currentTime - target;
    if (video.paused) return 0; // See `unknown`.
    if (next < -0.5) return 5000;
    if (offset !== undefined) {
      if (Math.abs(next - offset) < 0.5) return 0;
      if (target > before - offset && next < offset) return 5000;
    }
    return offsets.some(known => Math.abs(known - next) < 0.5) ? 0 : 1500;
  }

  function setOffset(next: number) {
    note('offset', next);
    offset = next;
    if (!offsets.some(known => Math.abs(known - next) < 0.05)) offsets.push(next);
  }

  // Seek to a known second to learn the offset, then return to where we were.
  // Stay clear of a break just passed: landing on its edge replays it silently.
  // But just before a break that lands behind it, so try both.
  function measure(near: number, back = video.currentTime, tries = 0, user?: { from?: number; near?: number }) {
    normalSpeed();
    const max = Number(slider()!.max);
    const ahead = Math.floor(near) + (ad || tries % 4 === 0 || tries % 4 === 3 ? 3 : 0);
    const target = Math.max(0, ahead < max ? ahead : Math.floor(max) - 2);
    note('measure (target, back)', target, back);
    goal = {position: target, coarse: true, back, tries, user, at: performance.now()};
    seekPeacock(target);
  }

  // Peacock loads whole pieces, and never fetches one when the target lies just
  // before what is loaded: the seek hangs for good, even after a resync. Seen live
  // on a new player after an outage. Further back it does load, so go there first.
  let unstuck = 0;
  function stuck() {
    if (!goal || goal.coarse || !video.seeking || unstuck === 3 || performance.now() - goal.at! < 3000) return false;
    for (let i = 0; i < video.buffered.length; i++) {
      const gap = video.buffered.start(i) - video.currentTime;
      if (gap > 0 && gap < 1.5) return ui() !== undefined;
    }
    return false;
  }

  function unstick() {
    const { position: exact, user } = goal!;
    const target = Math.max(0, Math.floor(exact) - 4 * ++unstuck);
    note('stuck, going back first (target, back)', target, exact + offset!);
    goal = {position: target, coarse: true, back: exact + offset!, user: user ?? {from: exact}, at: performance.now()};
    seekPeacock(target);
  }

  function check() {
    if (peacock.video() !== video) {
      ad = goal = undefined;
      return;
    }
    if (peacock.signals().countdown) {
      if (!ad) {
        // The seek that ran into this ad may not have been announced yet.
        const commanded = goal && goal.back === undefined ? goal.position : undefined;
        const unsure = goal?.unsure;
        enterAd(commanded);
        ad!.landing = commanded !== undefined;
        if (unsure) report(unsure.from);
      }
      ad!.since = ad!.gone = ad!.stuck = undefined;
      ad!.seen = true;
      ad!.settle = 300;
      goal = undefined;
      return;
    }
    if (stuck()) return unstick();
    // The trial seek did nothing, or ran into a break itself and the next one did
    // nothing: this is an ad waiting for play.
    if (goal?.user?.near !== undefined && video.paused && !video.seeking && performance.now() - goal.at! > 1500) waiting();
    const moving = video.paused || video.currentTime !== before;
    if (!video.seeking) before = video.currentTime;
    if (goal?.unsure) {
      const { unsure } = goal;
      const shown = ui();
      // The scrubber ticks on while paused, so keep an exact target.
      if (shown !== undefined && !unsure.exact) goal.position = shown;
      if (video.seeking || shown === undefined) unsure.since = performance.now();
      else if (performance.now() - unsure.since > unsure.wait) {
        if (goal.pause) setPlaying(false);
        measure(goal.position, video.currentTime, 0, {from: unsure.from, near: goal.position});
      }
      return;
    }
    if (!ad) return;
    const now = performance.now();
    if (ad.held && video.paused) {
      ad.since = ad.gone = ad.stuck = undefined;
      return;
    }
    // The countdown can vanish long before the ad ends. Only a stuck video without
    // either countdown or content is a failure, e.g. an error screen.
    ad.gone ??= now;
    if (moving || ad.stuck === undefined) ad.stuck = now;
    if (now - ad.stuck > 30000 || (!video.paused && now - ad.gone > 180000)) {
      ad = goal = undefined;
      return;
    }
    if (goal) return;
    const shown = ui();
    if (shown === undefined || video.seeking || (shown === 0 && ad.entry > 2)) {
      ad.since = undefined;
      return;
    }
    ad.since ??= now;
    if (now - ad.since >= ad.settle) measure(ad.user ? shown : ad.entry);
  }

  function finish() {
    const user = goal?.user ?? (ad?.user ? {} : undefined);
    goal = ad = undefined;
    unstuck = 0;
    if (user) report(user.from);
  }

  // Tell where the user went, unless it's where we were `from` a command anyway.
  function report(from?: number) {
    const at = ad ? ad.entry : position();
    if (from === undefined || Math.abs(at - from) > 3) tell({action: 'seek', position: at});
  }

  // The buttons can move the video before the scrubber follows, which looks like
  // an unknown offset. Measure once it's quiet; a countdown may still appear.
  function doubt(shown: number, from?: number, pause?: boolean, exact = false) {
    const wait = video.paused ? 400 : Math.max(1500, suspect(shown));
    offset ??= video.currentTime - shown;
    goal = {position: shown, coarse: true, pause, at: performance.now(), unsure: {since: performance.now(), wait, from, exact}};
  }

  // While paused an ad may wait without a countdown, ignoring all but play. The
  // scrubber is already on the target, so only a trial seek can tell.
  function waiting() {
    const { from, near } = goal!.user!;
    enterAd(from ?? near, Infinity);
    report(from);
  }

  function unknown(next: number) {
    if (next < -0.5) return true; // Ads only ever add raw time.
    if (offset !== undefined && next < offset - 1.5 && video.currentTime > before) return true;
    return !offsets.some(known => Math.abs(known - next) < 1.5);
  }

  function unfamiliar(shown: number) {
    return performance.now() - pressed < 1500 && unknown(video.currentTime - shown);
  }

  function coarse(target: number, pause?: boolean) {
    normalSpeed();
    const second = Math.min(Math.floor(target), Math.floor(Number(slider()!.max)));
    picked = undefined;
    note('coarse', target);
    goal = {position: target, coarse: true, pause, at: performance.now()};
    seekPeacock(second);
  }

  function fine(target: number, user?: { from?: number }) {
    normalSpeed();
    const raw = Math.min(target + offset!, video.duration);
    note('fine (target, raw)', target, raw);
    picked = undefined;
    goal = {position: raw - offset!, coarse: false, user, at: performance.now()};
    video.currentTime = raw;
  }

  function near(target: number) {
    return offset !== undefined && !goal?.coarse && Math.abs(target - content()) < 1;
  }

  function onSeeking() {
    const was = goal ? (goal.unsure ? 'doubt' : goal.back !== undefined ? 'measure' : goal.coarse ? 'coarse' : 'fine') : ad ? 'ad' : '-';
    note(`seeking, was ${was} (raw, slider, offset, before, goal)`, video.currentTime, ui(), offset, before, goal?.position);
    handleSeek();
    before = video.currentTime;
  }

  function handleSeek() {
    const now = performance.now();
    const chosen = picked && now - picked.at < 1500 ? picked.position : undefined;
    if (peacock.signals().countdown) {
      // Crossing an unwatched break: the ad starts now, the target follows it.
      if (ad && now - ad.began > 1000 && chosen === undefined) return;
      const commanded = goal && goal.back === undefined ? goal.position : undefined;
      if (!ad || chosen !== undefined) enterAd(chosen ?? commanded);
      else if (ad.landing) return;
      picked = undefined;
      ad!.landing = true;
      if (chosen !== undefined) tell({action: 'seek', position: chosen});
      else if (commanded === undefined) ad!.user = true; // Target unknown until the ad ends.
      return;
    }
    const shown = ui();
    if (shown === undefined) {
      if (ad) ad.landing = false;
      return;
    }
    if (goal?.unsure && chosen === undefined) {
      goal.unsure.since = now;
      return;
    }
    if (goal && !goal.coarse && chosen === undefined && Math.abs(video.currentTime - goal.position - offset!) < 0.5) return;
    if (goal?.coarse && chosen === undefined && Math.abs(shown - Math.floor(goal.position)) < 1.5) {
      if (goal.back === undefined && pressed > goal.at! - 300 && unfamiliar(Math.floor(goal.position))) {
        return doubt(shown, goal.position, goal.pause);
      }
      if (goal.user?.near !== undefined && !goal.tries && video.paused && Math.abs(video.currentTime - goal.back!) < 0.5) return waiting();
      const wait = goal.back === undefined ? suspect(Math.floor(goal.position)) : 0;
      if (wait) return enterAd(goal.position, wait);
      if (goal.back === undefined && video.paused && unknown(video.currentTime - Math.floor(goal.position))) {
        return doubt(Math.floor(goal.position), goal.position, goal.pause, true);
      }
      setOffset(video.currentTime - Math.floor(goal.position));
      if (goal.pause) setPlaying(false);
      return;
    }
    // The player hops over stalls by itself. Nothing changes: raw time still counts.
    if (!ad && !goal && chosen === undefined && offset !== undefined && Math.abs(video.currentTime - before) < 1.5
        && (now - pressed > 1500 || Math.abs(video.currentTime - offset - shown) < 3)) return;
    goal = undefined;
    picked = undefined;
    normalSpeed();
    // Peacock jumps over a break that was already watched. Not a user's seek,
    // and the scrubber lags behind by about a second.
    if (!ad && chosen === undefined && offset !== undefined && video.currentTime - before > 5
        && Math.abs(shown - (before - offset)) < 3) {
      if (now - pressed < 1500) return doubt(shown, before - offset);
      enterAd(before - offset);
      return;
    }
    if (ad) {
      // Peacock going to the target after the ad, unless the user just acted.
      const acted = now - pressed < 1500 && pressed >= ad.began && shown !== 0 && !(ad.seen && ad.landing);
      if (chosen === undefined && !acted) {
        ad.landing = false;
        ad.since = undefined;
        return;
      }
      const from = ad.seen ? undefined : ad.entry;
      ad = offset = undefined;
      if (chosen === undefined) return doubt(shown, from);
    }
    if (chosen === undefined && offset !== undefined && unfamiliar(shown)) return doubt(shown);
    const wait = suspect(shown);
    if (wait) enterAd(shown, wait);
    else if (video.paused && (offset !== undefined || video.currentTime < shown - 1) && unknown(video.currentTime - shown)) {
      tell({action: 'seek', position: shown});
      return doubt(shown, shown, false, chosen !== undefined);
    }
    // A nearby value is the same segment; the existing offset is as good.
    else if (offset === undefined || Math.abs(video.currentTime - shown - offset) >= 1.5) {
      setOffset(video.currentTime - shown);
    }
    tell({action: 'seek', position: position()});
  }

  function onSeeked() {
    if (peacock.signals().countdown) return check();
    if (!goal || goal.unsure || video.seeking || offset === undefined) return;
    const { coarse, position: target, back, tries = 0, user } = goal;
    if (!coarse) return finish();
    let resume = back === undefined ? target : back - offset;
    // Back to the exact target of a command, not just its whole second.
    if (user?.from !== undefined && video.paused && Math.abs(resume - user.from) < 1.5) resume = user.from;
    // A break lies in between, or the scrubber was wrong. Measure closer by.
    if (back !== undefined && Math.abs(resume - target) > 5) {
      if (tries === 5) return finish();
      if (ui() !== undefined) return measure(resume, back, tries + 1, user);
    }
    if (Math.abs(resume - content()) > 0.05) fine(resume, user);
    else finish();
  }

  // Compare state, not event names: our own calls update `playing` beforehand.
  // Presses during an ad count too: they say what should happen after it.
  function onToggle() {
    if (video.paused === !playing || video.ended) return;
    playing = !video.paused;
    if (!playing && performance.now() - pressed > 1500) unexplained = performance.now();
    tell({action: playing ? 'play' : 'pause'});
  }

  function onPick(event: Event) {
    if (!event.isTrusted) return;
    if (event.type !== 'input') {
      pressed = performance.now();
      note(event.type, video.currentTime);
    }
    const input = slider();
    if (input && event.target === input) {
      picked = {position: input.valueAsNumber, at: performance.now()};
    }
  }

  const bindings: [EventTarget, string, (event: Event) => void][] = [
    [video, 'seeking', onSeeking], [video, 'seeked', onSeeked],
    [video, 'play', onToggle], [video, 'pause', onToggle],
    [document, 'input', onPick], [document, 'mouseup', onPick], [document, 'keydown', onPick],
  ];
  for (const [target, type, handler] of bindings) target.addEventListener(type, handler, true);
  const timer = setInterval(check, 50);
  function close() {
    listener = undefined;
    normalSpeed();
    clearInterval(timer);
    for (const [target, type, handler] of bindings) target.removeEventListener(type, handler, true);
  }

  try {
    // Just after an ad the scrubber shows 0 for a moment.
    for (let i = 0; i < 60 && ui() === 0 && video.currentTime > 2; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (ad || ui() === undefined) throw new Error('Wait for the ad to finish, then resync');
    measure(ui()!);
    const deadline = performance.now() + settle;
    while (goal || offset === undefined) {
      if (ad) throw new Error('Wait for the ad to finish, then resync');
      if (performance.now() > deadline) throw new Error('Peacock did not respond to a seek');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  } catch (error) {
    close();
    throw error;
  }

  return {
    read: () => ({
      contentId: contentId(),
      phase: peacock.video() !== video ? 'unknown' : ad || peacock.signals().countdown ? 'ad'
        : ui() === undefined || offset === undefined ? 'unknown' : 'content',
      position: position(),
      playing: !video.paused,
      ready: !goal && !video.seeking && video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA,
    }),
    onIntent(next) {
      listener = next;
      return close; // The engine is done with this player: leave it alone.
    },
    pause() { setPlaying(false); },
    seek(target) {
      if (near(target)) fine(target);
      else coarse(target);
    },
    adjust(seconds) {
      if (ad || goal || video.paused) return;
      video.playbackRate = seconds > 0 ? 1 + speedup : 1 - speedup;
      clearTimeout(restore);
      restore = setTimeout(normalSpeed, Math.abs(seconds) / speedup * 1000);
    },
    cue(target, running) {
      if (near(target) || !running) {
        setPlaying(false);
        if (near(target)) fine(target);
        else coarse(target);
        return;
      }
      // A seek made while paused leaves an intervening ad paused as well.
      if (video.paused) {
        playing = true;
        void video.play().catch(() => { playing = !video.paused; });
      }
      coarse(target, true);
    },
    async play() {
      playing = true;
      try { await video.play(); } catch (error) {
        playing = !video.paused;
        throw error;
      }
    },
    close,
  };
}
