import { countdown, countdownSeconds, slider, video as findVideo } from './dom.ts';
import { note } from './log.ts';
import { Timeline, type AdMap } from './map.ts';

// Follows the page from its start, because the raw timeline depends on which breaks
// have played since the video was loaded.
let maps: AdMap[] = [];
let video: HTMLVideoElement | null = null;
let source = '';
let used = -1; // the map of the previous video
let timeline: Timeline | undefined;
let stream: object | null = null;
let sought = -1; // the raw destination of the last seek
let unexplained = -1; // the time since which the player has contradicted the map

function valid(map: any): map is AdMap {
  const number = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  return number(map?.id) && number(map.duration) && Array.isArray(map.breaks) && map.breaks.length < 100
    && map.breaks.every((b: any) => number(b?.at) && (b.ads === undefined || Array.isArray(b.ads) && b.ads.length < 20 && b.ads.every(number)));
}

document.addEventListener('coplay-maps', event => {
  try {
    maps = JSON.parse((event as CustomEvent<string>).detail).filter(valid);
    const own = maps.find(map => map.id === timeline?.id);
    if (own) timeline?.update(own);
  } catch { /* Without a valid map the adapter measures positions instead. */ }
});
document.dispatchEvent(new Event('coplay-maps-request'));

// The initial duration of the video includes the content and any ads before it that
// Peacock has already inserted, for example only the first of four.
function matches(map: AdMap, duration: number) {
  const opening = map.breaks.find(b => b.at === 0)?.ads ?? [];
  let expected = map.duration;
  return [0, ...opening].some(ad => Math.abs(duration - (expected += ad)) < 0.2);
}

function follow() {
  const next = findVideo();
  if (next !== video || (next?.currentSrc ?? '') !== source) {
    if (timeline) used = timeline.id;
    timeline = undefined;
    if (next !== video) next?.addEventListener('seeking', () => { sought = next.currentTime; });
    video = next;
    source = next?.currentSrc ?? '';
    stream = next && {};
    unexplained = sought = -1;
  }
  if (!video) return;
  if (!timeline) {
    const {duration} = video;
    const map = maps.filter(map => map.id > used && matches(map, duration)).at(-1);
    if (!map) return;
    timeline = new Timeline(map);
    note('map (duration, breaks)', map.duration, map.breaks.length);
  }
  if (video.seeking) return;
  if (countdown()) {
    const seconds = countdownSeconds();
    if (timeline.enter(video.currentTime, true) && (seconds === undefined || timeline.confirm(video.currentTime, seconds))) unexplained = -1;
    else contradict();
  } else {
    // Only a seek stops at an ad slightly before its start. Playback that is paused at the
    // same position has not reached the ad.
    if (slider()) timeline.enter(video.currentTime, false, video.paused && Math.abs(video.currentTime - sought) < 0.01);
    // Peacock removes the scrubber during an ad, so a listed break that plays with a
    // scrubber and without a countdown is content.
    if (slider() && !video.paused && timeline.locate(video.currentTime).ad) contradict();
    else unexplained = -1;
  }
}

function contradict() {
  if (unexplained < 0) unexplained = performance.now();
  else if (performance.now() - unexplained > 3000) abandon();
}
setInterval(follow, 50);

// Discards a map that contradicts the player. The new identity causes the session to
// attach again, and the adapter then measures positions.
export function abandon() {
  if (!timeline) return;
  note('map discarded', video?.currentTime);
  used = timeline.id;
  timeline = undefined;
  stream = {};
}

// Identifies the loaded video. A video element can be reused for another stream.
export function currentStream() {
  follow();
  return stream;
}

export function timelineOf(of: HTMLVideoElement) {
  follow();
  return of === video ? timeline : undefined;
}
