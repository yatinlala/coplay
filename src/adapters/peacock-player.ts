import type { Intent, Player } from '../sync/contracts.ts';
import { peacock } from './peacock.ts';
import { seekPeacock } from './peacock-seek.ts';

const settle = 8000;
const speedup = 0.08;

// The same episode opens as /vod/_/<id> or /vod/GMO_.../<id>, depending on the
// link that was followed. Only the final ID identifies it.
function contentId() {
  const id = location.pathname.match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?=\/?$)/i)?.[0];
  return id?.toLowerCase() ?? location.pathname;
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
  let goal: { position: number; coarse: boolean; pause?: boolean; back?: number } | undefined;
  let playing = !video.paused;
  // From the first sign of an ad until the offset is measured again.
  let ad: { entry: number; moved: boolean; user: boolean; tries: number; returning?: boolean; since?: number; settle: number } | undefined;
  let picked: { position: number; at: number } | undefined;
  let last = 0;
  let before = video.currentTime; // raw time at the previous check
  const offsets: number[] = [];
  let listener: ((intent: Intent) => void) | undefined;

  function slider() {
    return document.querySelector<HTMLInputElement>('input[type="range"][data-testid="scrubber-bar"]');
  }

  function ui() {
    const input = slider();
    if (!input || input.disabled || !input.max || peacock.signals().countdown) return undefined;
    return input.valueAsNumber;
  }

  function position() {
    return Math.max(0, offset === undefined ? last : video.currentTime - offset);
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
    normalSpeed();
    last = entry ?? position();
    offset = goal = undefined;
    ad = {entry: last, moved: false, user: false, tries: 0, settle};
  }

  // A seek made while playing starts an unwatched ad up to a second before the
  // countdown appears, with the scrubber already on the target. Ads only ever
  // add raw time, so landing too early means an ad. Returns the settle time for
  // a suspected ad, or 0 for content.
  function suspect(target: number) {
    const next = video.currentTime - target;
    if (next < -0.5) return 5000;
    if (offset === undefined || Math.abs(next - offset) < 0.5) return 0;
    if (target > before - offset) return next < offset ? 5000 : 0;
    return offsets.some(known => Math.abs(known - next) < 0.5) ? 0 : 1500;
  }

  function setOffset(next: number) {
    offset = next;
    if (!offsets.some(known => Math.abs(known - next) < 0.05)) offsets.push(next);
  }

  // Seek to a known second to learn the offset, then return to where we were.
  // Stay clear of a break just passed: landing on its edge replays it silently.
  function measure(near: number) {
    normalSpeed();
    const max = Number(slider()!.max);
    const target = Math.floor(near) + 3 < max ? Math.floor(near) + 3 : Math.max(0, Math.floor(max) - 2);
    goal = {position: target, coarse: true, back: video.currentTime};
    seekPeacock(target);
  }

  function check() {
    if (peacock.signals().countdown) {
      if (!ad) enterAd();
      ad!.since = undefined;
      ad!.settle = 300;
      if (goal) goal = undefined;
      return;
    }
    if (!video.seeking) before = video.currentTime;
    if (!ad || goal) return;
    const shown = ui();
    if (shown === undefined || video.seeking || (shown === 0 && ad.entry > 2)) {
      ad.since = undefined;
      return;
    }
    ad.since ??= performance.now();
    if (performance.now() - ad.since >= ad.settle) measure(expected(shown) + 5 * ad.tries);
  }

  function expected(shown: number) { return ad!.moved ? shown : ad!.entry; }

  function finish() {
    goal = undefined;
    if (!ad) return;
    const { user } = ad;
    ad = undefined;
    if (user) listener?.({action: 'seek', position: position()});
  }

  function coarse(target: number, pause?: boolean) {
    normalSpeed();
    goal = {position: target, coarse: true, pause};
    seekPeacock(Math.floor(target));
  }

  function fine(target: number) {
    normalSpeed();
    goal = {position: target, coarse: false};
    video.currentTime = target + offset!;
  }

  function near(target: number) {
    return offset !== undefined && Math.abs(target - position()) < 1;
  }

  function onSeeking() {
    const shown = ui();
    if (shown === undefined) {
      // Crossing an unwatched break: the ad starts now, the target follows it.
      if (!peacock.signals().countdown || ad) return;
      const commanded = goal?.position;
      const chosen = picked && performance.now() - picked.at < 1500 ? picked.position : undefined;
      enterAd(commanded ?? chosen);
      if (commanded !== undefined) return;
      if (chosen !== undefined) listener?.({action: 'seek', position: chosen});
      else ad!.user = true; // Target unknown until the ad ends.
      return;
    }
    if (goal && !goal.coarse) return;
    if (goal && Math.abs(shown - Math.floor(goal.position)) < 1.5) {
      const wait = goal.back === undefined ? suspect(Math.floor(goal.position)) : 0;
      if (wait) return enterAd(goal.position, wait);
      setOffset(video.currentTime - Math.floor(goal.position));
      if (goal.pause) setPlaying(false);
      return;
    }
    goal = undefined;
    normalSpeed();
    // Peacock jumps over a break that was already watched. Not a user's seek,
    // and the scrubber lags behind by about a second.
    if (!ad && offset !== undefined && video.currentTime - before > 5
        && Math.abs(shown - (before - offset)) < 3) {
      enterAd(before - offset);
      return;
    }
    if (ad) {
      if (ad.returning) ad.returning = false;
      else ad.moved = true;
      ad.since = undefined;
      return;
    }
    const wait = suspect(shown);
    if (wait) enterAd(shown, wait);
    // A nearby value is the same segment; the existing offset is as good.
    else if (offset === undefined || Math.abs(video.currentTime - shown - offset) >= 1.5) {
      setOffset(video.currentTime - shown);
    }
    listener?.({action: 'seek', position: position()});
  }

  function onSeeked() {
    if (!goal || video.seeking || offset === undefined) return;
    const { coarse, position: target, back } = goal;
    if (!coarse) return finish();
    const resume = back === undefined ? target : back - offset;
    if (back !== undefined && Math.abs(resume - target) > (ad ? 8 : 30)) {
      if (!ad || ++ad.tries === 4) return finish();
      // Landed on the wrong side of the break. Return and measure further on.
      goal = offset = undefined;
      ad.since = undefined;
      ad.returning = true;
      video.currentTime = back;
      return;
    }
    if (Math.abs(resume - position()) > 0.05) fine(resume);
    else finish();
  }

  // Compare state, not event names: our own calls update `playing` beforehand.
  // Presses during an ad count too: they say what should happen after it.
  function onToggle() {
    if (video.paused === !playing || video.ended) return;
    playing = !video.paused;
    listener?.({action: playing ? 'play' : 'pause'});
  }

  function onPick(event: Event) {
    const input = slider();
    if (event.isTrusted && input && event.target === input) {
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
      phase: ad || peacock.signals().countdown ? 'ad'
        : peacock.video() !== video || ui() === undefined || offset === undefined ? 'unknown' : 'content',
      position: position(),
      playing: !video.paused,
      ready: !goal && !video.seeking && video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA,
    }),
    onIntent(next) {
      listener = next;
      return () => { listener = undefined; };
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
