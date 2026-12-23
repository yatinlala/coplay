import type { Intent, Player } from '../../sync/contracts.ts';
import { video as findVideo, countdown, slider, contentSlider } from './dom.ts';
import { note, pausedUnexpectedly } from './log.ts';
import { mappedPlayer } from './mapped.ts';
import { seekPeacock } from './seek.ts';
import { timelineOf } from './track.ts';

export { trace, unexplainedPause } from './log.ts';

const settle = 20000;
const speedup = 0.08;

// The same episode has the paths /vod/_/<id> and /vod/GMO_.../<id>, depending on the
// link that opened it. Only the final ID identifies the episode.
export function contentId() {
  const id = location.pathname.match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?=\/?$)/i)?.[0];
  return id?.toLowerCase() ?? location.pathname;
}

// Returns whether content is available to synchronize, as opposed to an ad, a menu
// or a page that is still loading.
export function peacockReady() {
  return !!contentSlider() && (findVideo()?.readyState ?? 0) >= HTMLMediaElement.HAVE_FUTURE_DATA;
}

// A native seek uses whole content seconds. A fine seek adjusts raw time within the
// measured segment. Only calibration requires a raw position to return to.
type UserSeek = {from?: number; near?: number};
type Goal = {position: number; at: number} & (
  | {kind: 'coarse'; pause?: boolean}
  | {kind: 'fine'; user?: UserSeek}
  | {kind: 'measure'; back: number; tries: number; user?: UserSeek}
  | {kind: 'uncertain'; since: number; wait: number; exact: boolean; from?: number; pause?: boolean}
);

type Ad = {
  entry: number; began: number; settle: number;
  landing: boolean; user: boolean; seen: boolean; held: boolean;
  since?: number; gone?: number; stuck?: number;
};

// Content position = raw video time - offset. Raw time includes watched ads, so the
// offset depends on the segment. The scrubber displays whole seconds and resets to 0
// after an ad. In one recording it was then wrong by about 17 s for about 19 s. It
// is reliable only when a seek starts: raw time then equals the selected second plus
// the offset.
export async function peacockPlayer(signal?: AbortSignal): Promise<Player & { close(): void }> {
  signal?.throwIfAborted();
  const found = findVideo();
  if (!found || ui() === undefined) throw new Error('Open a Peacock video and let any ad finish');
  const video = found;
  const timeline = timelineOf(video);
  if (timeline) return mappedPlayer(video, contentId, timeline);
  // Without a map, for example after an update of Peacock, measure positions instead.
  // The scrubber maximum is rounded up. For example, 599.539 is displayed as 600.
  const seekLimit = Math.max(0, Math.floor(Number(slider()!.max)) - 1);
  let offset: number | undefined;
  let goal: Goal | undefined;
  let playing = !video.paused;
  // Set from the first sign of an ad until the offset is measured again. `landing`:
  // Peacock has yet to seek to the target. `user`: the user selected a target that
  // is still unknown. `seen`: the countdown appeared. `gone`: the time at which the
  // countdown disappeared.
  let ad: Ad | undefined;
  let picked: { position: number; at: number } | undefined; // selected on the scrubber, before the resulting seek
  let pressed = -Infinity;
  let last = 0;
  let before = video.currentTime; // raw time at the previous check or seek
  const offsets: number[] = [];
  let listener: ((intent: Intent) => void) | undefined;
  const tell = (intent: Intent) => {
    note('intent ' + intent.action, 'position' in intent ? intent.position : undefined);
    listener?.(intent);
  };

  function ui() { return contentSlider()?.valueAsNumber; }

  function content() {
    return Math.max(0, offset === undefined ? last : video.currentTime - offset);
  }

  // Report the destination of a commanded seek while it is in progress. Otherwise a
  // new command would use an intermediate position as its target.
  function position() {
    if (!goal) return content();
    switch (goal.kind) {
      case 'measure': return video.paused ? goal.user?.from ?? content() : content();
      case 'uncertain': return goal.from ?? goal.position;
      default: return goal.position;
    }
  }

  function commandedTarget() {
    return goal?.kind === 'measure' ? undefined : goal?.position;
  }

  let restore: ReturnType<typeof setTimeout> | undefined;
  function normalSpeed() {
    clearTimeout(restore);
    if (restore !== undefined) video.playbackRate = 1;
    restore = undefined;
  }

  function setPlaying(next: boolean) {
    normalSpeed();
    onToggle(); // Report a user action whose event is still pending.
    playing = next;
    if (!next) video.pause();
  }

  // `settle` is the time without a countdown after which the video is assumed to be
  // content.
  function enterAd(entry?: number, settle = 300) {
    note('ad (entry, settle)', entry, settle);
    normalSpeed();
    last = entry ?? position();
    offset = goal = undefined;
    ad = {entry: last, began: performance.now(), landing: settle > 300, user: false, seen: false,
      held: settle === Infinity, settle: Math.min(settle, 5000)};
  }

  // A seek during playback can start an unwatched ad up to a second before the
  // countdown appears, while the scrubber already displays the target. Ads only add
  // raw time, so a landing position that is too early indicates an ad. Returns the
  // settle time for a suspected ad, or 0 for content.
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

  // Seek to a whole second to measure the offset, then return to the previous
  // position. Avoid the edge of a break that was just passed, because landing on it
  // replays the break without a countdown. Immediately before a break, however, a
  // target further ahead lands behind the break, so alternate between both
  // directions.
  function measure(near: number, back = video.currentTime, tries = 0, user?: UserSeek) {
    normalSpeed();
    const max = Number(slider()!.max);
    const ahead = Math.floor(near) + (ad || tries % 4 === 0 || tries % 4 === 3 ? 3 : 0);
    const target = Math.max(0, ahead < max ? ahead : Math.floor(max) - 2);
    note('measure (target, back)', target, back);
    goal = {kind: 'measure', position: target, back, tries, user, at: performance.now()};
    seekPeacock(target);
  }

  // Peacock loads video in segments. It never fetches a segment when the target is
  // immediately before the buffered range, so the seek hangs permanently, even after
  // a resync. This was observed live on a new player after an outage. A target
  // further back does load, so seek there first.
  let unstuck = 0;
  function stuck() {
    if (goal?.kind !== 'fine' || !video.seeking || unstuck === 3 || performance.now() - goal.at < 3000) return false;
    for (let i = 0; i < video.buffered.length; i++) {
      const gap = video.buffered.start(i) - video.currentTime;
      if (gap > 0 && gap < 1.5) return ui() !== undefined;
    }
    return false;
  }

  function unstick(exact: number, user?: UserSeek) {
    const target = Math.max(0, Math.floor(exact) - 4 * ++unstuck);
    note('stuck, going back first (target, back)', target, exact + offset!);
    goal = {kind: 'measure', position: target, tries: 0, back: exact + offset!, user: user ?? {from: exact}, at: performance.now()};
    seekPeacock(target);
  }

  function check() {
    if (findVideo() !== video) {
      ad = goal = undefined;
      return;
    }
    if (countdown()) {
      if (!ad) {
        // The seek that reached this ad may not have been reported yet.
        const commanded = commandedTarget();
        const unsure = goal?.kind === 'uncertain' ? goal : undefined;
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
    if (goal?.kind === 'fine' && stuck()) return unstick(goal.position, goal.user);
    // If the trial seek had no effect, or if it reached a break and the next seek
    // had no effect, an ad is waiting for the user to press play.
    if (goal && 'user' in goal && goal.user?.near !== undefined && video.paused
        && !video.seeking && performance.now() - goal.at > 1500) waiting(goal.user);
    const moving = video.paused || video.currentTime !== before;
    if (!video.seeking) before = video.currentTime;
    if (goal?.kind === 'uncertain') {
      const shown = ui();
      // The scrubber continues to advance while paused, so keep an exact target.
      if (shown !== undefined && !goal.exact) goal.position = shown;
      if (video.seeking || shown === undefined) goal.since = performance.now();
      else if (performance.now() - goal.since > goal.wait) {
        if (goal.pause) setPlaying(false);
        measure(goal.position, video.currentTime, 0, {from: goal.from, near: goal.position});
      }
      return;
    }
    if (!ad) return;
    const now = performance.now();
    if (ad.held && video.paused) {
      ad.since = ad.gone = ad.stuck = undefined;
      return;
    }
    // The countdown can disappear long before the ad ends. Only a stalled video with
    // neither a countdown nor content indicates a failure, such as an error screen.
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

  // A delayed resync can seek back to the first position measured after a break.
  // Rounding that position down for the scrubber can replay the break without a
  // countdown.
  let postBreak: {position: number; offset: number} | undefined;
  function finish() {
    if (ad && offset !== undefined) postBreak = {position: content(), offset};
    const user = (goal && 'user' in goal ? goal.user : undefined) ?? (ad?.user ? {} : undefined);
    goal = ad = undefined;
    unstuck = 0;
    if (user) report(user.from);
  }

  // Report the user's destination unless it matches `from`, the target of a command.
  function report(from?: number) {
    const at = ad ? ad.entry : position();
    if (from === undefined || Math.abs(at - from) > 3) tell({action: 'seek', position: at});
  }

  // The skip buttons can move the video before the scrubber updates, which resembles
  // an unknown offset. Measure after both have settled. A countdown may still
  // appear.
  function doubt(shown: number, from?: number, pause?: boolean, exact = false) {
    const wait = video.paused ? 400 : Math.max(1500, suspect(shown));
    offset ??= video.currentTime - shown;
    const now = performance.now();
    goal = {kind: 'uncertain', position: shown, pause, at: now, since: now, wait, from, exact};
  }

  // While paused, an ad can wait without a countdown and ignore every control except
  // play. The scrubber already displays the target, so only a trial seek can detect
  // this state.
  function waiting({from, near}: UserSeek) {
    enterAd(from ?? near, Infinity);
    report(from);
  }

  function unknown(next: number) {
    if (next < -0.5) return true; // Ads only add raw time.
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
    goal = {kind: 'coarse', position: target, pause, at: performance.now()};
    seekPeacock(second);
  }

  function fine(target: number, user?: UserSeek) {
    normalSpeed();
    const raw = Math.min(target + offset!, video.duration);
    note('fine (target, raw)', target, raw);
    picked = undefined;
    goal = {kind: 'fine', position: raw - offset!, user, at: performance.now()};
    video.currentTime = raw;
  }

  function near(target: number) {
    if (offset === undefined) return false;
    if (postBreak?.offset === offset && target >= postBreak.position && target - postBreak.position < 1) return true;
    return (!goal || goal.kind === 'fine') && Math.abs(target - content()) < 1;
  }

  function onSeeking() {
    const was = goal?.kind ?? (ad ? 'ad' : '-');
    note(`seeking, was ${was} (raw, slider, offset, before, goal)`, video.currentTime, ui(), offset, before, goal?.position);
    handleSeek();
    before = video.currentTime;
  }

  function handleSeek() {
    const now = performance.now();
    const chosen = picked && now - picked.at < 1500 ? picked.position : undefined;
    if (countdown()) {
      // This seek crosses an unwatched break. The ad plays first, and Peacock seeks
      // to the target afterwards.
      if (ad && now - ad.began > 1000 && chosen === undefined) return;
      const commanded = commandedTarget();
      if (!ad || chosen !== undefined) enterAd(chosen ?? commanded);
      else if (ad.landing) return;
      picked = undefined;
      ad!.landing = true;
      if (chosen !== undefined) tell({action: 'seek', position: chosen});
      else if (commanded === undefined) ad!.user = true; // The target is unknown until the ad ends.
      return;
    }
    const shown = ui();
    if (shown === undefined) {
      if (ad) ad.landing = false;
      return;
    }
    if (goal?.kind === 'uncertain' && chosen === undefined) {
      goal.since = now;
      return;
    }
    if (goal?.kind === 'fine' && chosen === undefined && Math.abs(video.currentTime - goal.position - offset!) < 0.5) return;
    if ((goal?.kind === 'coarse' || goal?.kind === 'measure') && chosen === undefined
        && Math.abs(shown - Math.floor(goal.position)) < 1.5) {
      const second = Math.floor(goal.position);
      if (goal.kind === 'coarse') {
        if (pressed > goal.at - 300 && unfamiliar(second)) return doubt(shown, goal.position, goal.pause);
        const wait = suspect(second);
        if (wait) return enterAd(goal.position, wait);
        if (video.paused && unknown(video.currentTime - second)) return doubt(second, goal.position, goal.pause, true);
      } else if (goal.user?.near !== undefined && !goal.tries && video.paused
          && Math.abs(video.currentTime - goal.back) < 0.5) {
        return waiting(goal.user);
      }
      setOffset(video.currentTime - second);
      if (goal.kind === 'coarse' && goal.pause) setPlaying(false);
      return;
    }
    // The player skips over short stalls automatically. The offset remains valid.
    if (!ad && !goal && chosen === undefined && offset !== undefined && Math.abs(video.currentTime - before) < 1.5
        && (now - pressed > 1500 || Math.abs(video.currentTime - offset - shown) < 3)) return;
    goal = undefined;
    picked = undefined;
    normalSpeed();
    // Peacock skips a break that was already watched. This is not a user seek, and
    // the scrubber lags behind by about a second.
    if (!ad && chosen === undefined && offset !== undefined && video.currentTime - before >= 1.5
        && Math.abs(shown - (before - offset)) < 3) {
      if (now - pressed < 1500) return doubt(shown, before - offset);
      enterAd(before - offset);
      return;
    }
    if (ad) {
      // Peacock is seeking to the target after the ad, unless the user has just used
      // a control.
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
    // A similar offset belongs to the same segment, so keep the existing one.
    else if (offset === undefined || Math.abs(video.currentTime - shown - offset) >= 1.5) {
      setOffset(video.currentTime - shown);
    }
    tell({action: 'seek', position: position()});
  }

  function onSeeked() {
    if (countdown()) return check();
    if (!goal || goal.kind === 'uncertain' || video.seeking || offset === undefined) return;
    if (goal.kind === 'fine') return finish();
    let resume = goal.position;
    let user: UserSeek | undefined;
    if (goal.kind === 'measure') {
      const {back, tries} = goal;
      user = goal.user;
      resume = back - offset;
      if (user?.from !== undefined && video.paused && Math.abs(resume - user.from) < 1.5) resume = user.from;
      // Either a break separates the two positions or the scrubber was wrong.
      // Measure closer to the destination.
      if (Math.abs(resume - goal.position) > 5) {
        if (tries === 5) return finish();
        if (ui() !== undefined) return measure(resume, back, tries + 1, user);
      }
    }
    if (Math.abs(resume - content()) > 0.05) fine(resume, user);
    else finish();
  }

  // Compare the state instead of relying on event types, because adapter commands
  // update `playing` before the event fires. Controls used during an ad also count:
  // they determine the state after the ad.
  function onToggle() {
    // The end of the video pauses it without a user action.
    if (video.ended) playing = !video.paused;
    if (video.paused === !playing) return;
    playing = !video.paused;
    if (!playing && performance.now() - pressed > 1500) pausedUnexpectedly();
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

  signal?.addEventListener('abort', close, {once: true});
  try {
    // Immediately after an ad, the scrubber briefly displays 0.
    for (let i = 0; i < 60 && ui() === 0 && video.currentTime > 2; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      signal?.throwIfAborted();
    }
    if (ad || ui() === undefined) throw new Error('Wait for the ad to finish, then resync');
    measure(ui()!);
    const deadline = performance.now() + settle;
    while (goal || offset === undefined) {
      if (ad) throw new Error('Wait for the ad to finish, then resync');
      if (performance.now() > deadline) throw new Error('Peacock did not respond to a seek');
      await new Promise(resolve => setTimeout(resolve, 50));
      signal?.throwIfAborted();
    }
  } catch (error) {
    if (!signal?.aborted) close();
    throw error;
  } finally {
    signal?.removeEventListener('abort', close);
  }

  return {
    read() {
      const input = slider();
      const phase = findVideo() !== video ? 'unknown' : ad || countdown() ? 'ad'
        : !input?.max || input.disabled || offset === undefined ? 'unknown' : 'content';
      return {
        contentId: contentId(), seekLimit, phase, position: position(), playing: !video.paused,
        ready: !goal && !video.seeking && video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA,
      };
    },
    onIntent(next) {
      listener = next;
      return close; // Unsubscribing also releases the player.
    },
    // See `pause` in mapped.ts.
    pause() { if (!listener || !(goal && 'pause' in goal && goal.pause)) setPlaying(false); },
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
      // Without a map, an ad before the target is unknown. Playing in case there is one would move a
      // paused party about a second past the target.
      if (near(target) || !running) {
        setPlaying(false);
        if (near(target)) fine(target);
        else coarse(target);
        return;
      }
      // If the player is paused during a seek, an ad in between is paused as well.
      onToggle();
      if (video.paused) {
        playing = true;
        void video.play().catch(() => { playing = !video.paused; });
      }
      coarse(target, true);
    },
    async play() {
      onToggle();
      playing = true;
      try { await video.play(); } catch (error) {
        playing = !video.paused;
        throw error;
      }
    },
    close,
  };
}
