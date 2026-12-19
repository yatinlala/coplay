import { htmlPlayer } from './player';

function visible(id: string) {
  return document.querySelector(`[data-testid="${id}"]`)
    ?.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ?? false;
}

// Keep only clock tokens, never page text. Order and meaning are unverified:
// a scrub preview, remaining time or a hidden control may also be present.
function clocks() {
  const times = new Set<string>();
  function collect(text: string) {
    for (const match of text.matchAll(/(?<![\d:])-?(?:\d{1,2}:[0-5]\d|\d{1,3}):[0-5]\d(?![\d:])/g)) {
      times.add(match[0]);
      if (times.size === 6) break;
    }
  }
  const roots = document.querySelectorAll('.playback-container, .playback-controls, [data-testid="overlay"], [data-testid="pips-wrapper"]');
  for (const root of roots) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node && times.size < 6; node = walker.nextNode()) {
      const text = node.nodeValue;
      if (text?.includes(':') && !node.parentElement?.closest('[data-testid="countdown"], script, style')) collect(text);
    }
  }
  for (const slider of document.querySelectorAll('[role="slider"][aria-valuetext], input[type="range"][aria-valuetext]')) {
    if (times.size === 6) break;
    collect(slider.getAttribute('aria-valuetext')!);
  }
  return [...times];
}

// Candidate signals only. A visible countdown isn't yet proof of an ad.
export const peacock = htmlPlayer(
  () => document.querySelector<HTMLVideoElement>('video#core-video-shaka')
    ?? document.querySelector('video'),
  () => ({ countdown: visible('countdown'), spinner: visible('loading-spinner') }),
  clocks,
);
