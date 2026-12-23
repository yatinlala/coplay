import type { Intent, Player } from '../../sync/contracts.ts';
import { contentSlider, countdown, slider, video as findVideo } from './dom.ts';
import { note, pausedUnexpectedly } from './log.ts';
import type { Timeline } from './map.ts';
import { seekPeacock } from './seek.ts';
import { abandon, timelineOf } from './track.ts';

const speedup = 0.08;

// `coarse` uses the scrubber, which loads any position but only in whole seconds.
// `fine` sets the raw time, which hangs unless that position is already buffered.
// `began` is set once the video has started to seek.
type Goal = {kind: 'coarse' | 'fine' | 'user'; target: number; at: number; tries: number; pause?: boolean; waiting?: number; second?: number; began?: boolean};
// `landing` is the position that Peacock seeks to after the ad. `report` is set if the
// user started a seek whose target becomes known only at that point. `pressed` is set if
// a recent key or button press may have started such a seek. `acted` is set by a press
// after the break, when the scrubber may still be missing. `shown` is the time since which
// the video has advanced with a visible scrubber.
type Ad = {acted?: boolean; shown?: number; second?: number; entry: number; landing?: number; report?: boolean; pressed: boolean; over?: number; stuck: number; raw: number};

// Controls a player whose ad breaks are known, so that positions are calculated instead
// of measured.
export function mappedPlayer(video: HTMLVideoElement, contentId: () => string, timeline: Timeline): Player & {close(): void} {
  let goal: Goal | undefined;
  let ad: Ad | undefined;
  let playing = !video.paused;
  let picked: {position: number; at: number} | undefined;
  let pressed = -Infinity;
  let before = video.currentTime;
  // Peacock cannot reach every position exactly. Report the requested position until the
  // video moves on, or the engine would repeat the seek.
  let held: {raw: number; position: number} | undefined;
  let listener: ((intent: Intent) => void) | undefined;
  let restore: ReturnType<typeof setTimeout> | undefined;
  const now = () => performance.now();
  const inAd = () => countdown() || timeline.locate(video.currentTime).ad;
  const current = () => timelineOf(video) === timeline;
  const max = Number(slider()?.max ?? Infinity);

  function tell(intent: Intent) {
    note('intent ' + intent.action, 'position' in intent ? intent.position : undefined);
    listener?.(intent);
  }

  function position() {
    if (ad) return ad.landing ?? ad.entry;
    if (goal) return goal.target;
    if (held?.raw === video.currentTime) return held.position;
    return timeline.locate(video.currentTime).position;
  }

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

  function enterAd(landing = goal?.target, second = goal?.second) {
    normalSpeed();
    ad = {second, entry: landing ?? position(), landing, pressed: now() - pressed < 1500, stuck: now(), raw: video.currentTime};
    note('ad (entry, raw)', ad.entry, video.currentTime);
    goal = held = undefined;
  }

  function leaveAd() {
    const at = timeline.locate(video.currentTime).position;
    const report = ad?.report || (ad?.landing === undefined && ad?.pressed && Math.abs(at - ad.entry) > 1.6);
    ad = undefined;
    note('ad over (position, raw)', position(), video.currentTime);
    if (report) tell({action: 'seek', position: position()});
  }

  function buffered(raw: number) {
    for (let i = 0; i < video.buffered.length; i++) {
      if (raw >= video.buffered.start(i) && raw < video.buffered.end(i) - 0.5) return true;
    }
    return false;
  }

  function coarse(target: number, pause = false, tries = 0) {
    normalSpeed();
    held = picked = undefined;
    note('coarse', target);
    goal = {kind: 'coarse', target, pause, tries, at: now()};
    goal.second = Math.min(Math.max(0, timeline.scrubber(target) - (tries === 2 ? 4 : 0)), Math.floor(max));
    seekPeacock(goal.second);
  }

  function fine(target: number, tries = 0) {
    normalSpeed();
    held = picked = undefined;
    const aim = timeline.reachable(target);
    const raw = Math.min(aim + timeline.offset(aim), video.duration);
    note('fine (target, raw)', target, raw);
    goal = {kind: 'fine', target, tries, at: now()};
    video.currentTime = raw;
  }

  function moveTo(position: number, pause = false) {
    const target = Math.min(position, max);
    const aim = timeline.reachable(target);
    // A direct seek must not bypass an ad, so it stays within what is loaded nearby.
    const from = timeline.locate(video.currentTime).position;
    const direct = target < from + 1 && !timeline.unplayed(from, target);
    if (direct && !video.seeking && buffered(aim + timeline.offset(aim))) {
      if (pause) setPlaying(false);
      fine(target);
    } else coarse(target, pause);
  }

  // Continues a seek that ended too early. Peacock ignores the scrubber if it already displays
  // the selected second, so the raw time is set directly if the target is loaded.
  function finish(target: number, tries: number, pause = false) {
    const aim = timeline.reachable(target);
    if (!pause && buffered(aim + timeline.offset(aim))) fine(target, tries + 1);
    else coarse(target, pause, tries + 1);
  }

  function arrive() {
    if (!goal || ad) return;
    const {kind, target, pause, tries} = goal;
    const at = timeline.locate(video.currentTime).position;
    // A seek beyond the duration of the video lands too early, also if the user started it.
    if (kind === 'user' && goal.second !== undefined && at < target - 0.5 && tries < 3 && !timeline.unplayed(at, target)) {
      return finish(target, tries);
    }
    if (kind === 'coarse') {
      // An earlier seek ended. Peacock can start a scrubber seek with a delay.
      if (!goal.began) return;
      if (pause) setPlaying(false);
      if (Math.abs(at - target) > 6) {
        note('unexpected position (expected, actual)', target, at);
        // A seek beyond the duration of the video lands too early. The duration grows
        // as Peacock loads more, so repeat the seek before discarding the map.
        if (tries < 3) return finish(target, tries, pause);
        goal = undefined;
        return abandon();
      }
      const aim = timeline.reachable(target);
      if (Math.abs(at - aim) > 0.04 && !timeline.unplayed(at, aim)) {
        if (buffered(aim + timeline.offset(aim))) return fine(target, tries);
        // The target can lie just beyond the loaded range. A paused video still loads it.
        goal.waiting ??= now();
        if (video.paused && now() - goal.waiting < 2000) return;
      }
      if (Math.abs(at - target) >= 1.1 && tries < 3) return coarse(target, pause, tries + 1);
    }
    goal = undefined;
    if (Math.abs(at - target) < 1.1 && kind !== 'user') held = {raw: video.currentTime, position: target};
  }

  function check() {
    if (!current()) {
      goal = undefined;
      // The countdown shows an ad without a map as well.
      if (!countdown() || findVideo() !== video) ad = undefined;
      return;
    }
    if (inAd()) {
      if (!ad) enterAd();
      if (ad) {
        ad.over = undefined;
        ad.acted = false;
      }
    } else if (ad && contentSlider() && !video.seeking) {
      ad.over ??= now();
      // Peacock seeks to the landing position shortly after the ad ends.
      // If the ads of a break are missing from the map, only its countdown shows that it
      // plays, up to 0.9 s after its start.
      const at = timeline.locate(video.currentTime).position;
      const landed = (ad.landing === undefined || Math.abs(at - ad.landing) < 1.6) && !timeline.unplayed(at - 1, at);
      if (now() - ad.over > (landed ? 250 : 2500)) leaveAd();
    }
    if (ad) {
      // An ad removes the scrubber. If it remains while the video plays, the break did not
      // play. The countdown can appear up to 0.9 s after a seek.
      if (!contentSlider() || video.paused || video.seeking || video.currentTime === ad.raw) ad.shown = undefined;
      else if (now() - (ad.shown ??= now()) > 2000 && timeline.cancel(video.currentTime)) {
        note('no ad (raw)', video.currentTime);
        return leaveAd();
      }
      // Without a countdown, the video must advance within the break. Otherwise Peacock
      // displays an error or the map is wrong.
      if (video.paused || countdown() || (timeline.locate(video.currentTime).ad && video.currentTime !== ad.raw)) ad.stuck = now();
      ad.raw = video.currentTime;
      if (now() - ad.stuck > 30000) abandon();
    } else if (goal && video.seeking && now() - goal.at > 3000 && goal.kind !== 'user' && goal.tries < 3) {
      note('stuck', goal.target);
      coarse(goal.target, goal.pause, goal.tries + 1);
    } else if (goal?.kind === 'coarse' && !goal.began && !video.seeking && now() - goal.at > 1500) {
      // Peacock ignored the scrubber. The third attempt selects a different second.
      note('ignored', goal.target);
      const {target, pause, tries} = goal;
      goal = undefined;
      if (tries < 3) coarse(target, pause, Math.max(2, tries + 1));
    } else if (goal?.waiting && !video.seeking) arrive();
    if (!video.seeking) before = video.currentTime;
  }

  // The target of a seek by a button remains unknown until the ad ends. Report the break
  // now, so that the other player crosses it and both ads play at the same time.
  function reportBreak() {
    if (!ad) return;
    ad.report = true;
    ad.entry = timeline.locate(video.currentTime).position;
    tell({action: 'seek', position: ad.entry});
  }

  function onSeeking() {
    if (!current()) return;
    const raw = video.currentTime, from = before;
    before = raw;
    if (goal) goal.began = true;
    const chosen = picked && now() - picked.at < 1500 ? picked.position : undefined;
    note('seeking (raw, from, goal)', raw, from, goal?.target);
    // The seek stops at an unplayed break, possibly before the countdown appears.
    const second = chosen ?? (ad && !inAd() ? ad.second : goal?.second);
    const landing = second === undefined ? undefined : timeline.land(second, raw);
    // The user can start another seek before this one is complete. Ad lengths are multiples
    // of 5.005 s, so a 10 s button press can resemble an omitted ad.
    if (landing === 'content') {
      if (goal) goal.second = undefined;
      if (ad) ad.second = undefined;
    }
    const stopped = landing === 'break' || (!landing && timeline.enter(raw, false, true, !goal && Math.abs(raw - from) > 1.5) && timeline.locate(raw).ad);
    if (chosen !== undefined) {
      picked = ad = undefined;
      normalSpeed();
      held = undefined;
      goal = {kind: 'user', target: chosen, second: chosen, tries: 0, at: now()};
      if (stopped || countdown()) enterAd(chosen, chosen);
      return tell({action: 'seek', position: chosen});
    }
    if (ad) {
      // The countdown of an ad can appear before the seek that a button started.
      if (ad.pressed && !ad.report && ad.landing === undefined && stopped && Math.abs(raw - from) > 1.5) return reportBreak();
      if (!ad.acted || (ad.landing !== undefined && Math.abs(timeline.locate(raw).position - ad.landing) < 1.6)) return;
      ad = undefined;
    }
    const at = timeline.locate(raw).position;
    const acted = goal ? pressed >= goal.at : now() - pressed < 1500;
    if (goal?.kind === 'fine' && Math.abs(at - goal.target) < 0.6) return;
    if (goal && !(acted && Math.abs(at - goal.target) > 1.5)) {
      if (stopped) enterAd();
      return;
    }
    if (!goal && (timeline.skipped(from, raw) || Math.abs(raw - from) < 1.5)) return;
    normalSpeed();
    held = undefined;
    if (stopped || countdown()) {
      goal = undefined;
      enterAd();
      return reportBreak();
    }
    goal = {kind: 'user', target: at, tries: 0, at: now()};
    tell({action: 'seek', position: at});
  }

  function onSeeked() {
    check();
    if (!video.seeking) arrive();
  }

  // Compare the state instead of relying on event types, because commands update
  // `playing` before the event fires. Controls used during an ad also count.
  function onToggle() {
    // The end of the video pauses it without a user action.
    if (video.ended) playing = !video.paused;
    if (video.paused === !playing) return;
    playing = !video.paused;
    if (!playing && now() - pressed > 1500) pausedUnexpectedly();
    tell({action: playing ? 'play' : 'pause'});
  }

  function onPick(event: Event) {
    if (!event.isTrusted) return;
    if (event.type !== 'input') pressed = now();
    if (ad && !inAd()) ad.acted = true;
    const input = slider();
    if (input && event.target === input) picked = {position: input.valueAsNumber, at: now()};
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

  return {
    read() {
      const phase = !current() ? (ad && countdown() ? 'ad' : 'unknown') : ad || inAd() ? 'ad' : contentSlider() ? 'content' : 'unknown';
      return {
        contentId: contentId(), seekLimit: Math.max(0, Math.floor(max) - 1), phase, position: position(), playing: !video.paused,
        ready: !goal && !video.seeking && video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA,
      };
    },
    onIntent(next) {
      listener = next;
      return close; // Unsubscribing also releases the player.
    },
    // A cue pauses the video when it arrives. An earlier pause could stop an ad before the
    // target, because the ad is not detectable until the seek starts.
    pause() { if (!listener || !goal?.pause) setPlaying(false); },
    seek(target) { moveTo(target); },
    adjust(seconds) {
      if (ad || goal || video.paused) return;
      video.playbackRate = seconds > 0 ? 1 + speedup : 1 - speedup;
      clearTimeout(restore);
      restore = setTimeout(normalSpeed, Math.abs(seconds) / speedup * 1000);
    },
    cue(target, running) {
      // If the player is paused during a seek, an ad in between is paused as well and then waits
      // for the user, although it could play while the party is paused.
      if (!running && !timeline.unplayed(timeline.locate(video.currentTime).position, Math.min(target, max))) {
        setPlaying(false);
        return moveTo(target);
      }
      onToggle();
      if (video.paused) {
        playing = true;
        void video.play().catch(() => { playing = !video.paused; });
      }
      moveTo(target, true);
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
