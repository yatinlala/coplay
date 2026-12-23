function visible(id: string) {
  return document.querySelector(`[data-testid="${id}"]`)
    ?.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ?? false;
}

// Collect only clock tokens, never page text. Their order and meaning are
// unverified: a scrub preview, the remaining time or a hidden control may also be
// present.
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

export function slider() {
  return document.querySelector<HTMLInputElement>('input[type="range"][data-testid="scrubber-bar"]');
}

export function countdown() { return visible('countdown'); }

// Returns the seconds until the end of the break, if the countdown shows them.
export function countdownSeconds() {
  const match = document.querySelector('[data-testid="countdown"]')?.textContent?.trim().match(/^(?:(\d{1,2}):)?(\d{1,3})$/);
  return match ? Number(match[1] ?? 0) * 60 + Number(match[2]) : undefined;
}

export function contentSlider() {
  const input = slider();
  return input?.max && !input.disabled && !countdown() ? input : undefined;
}

export function video() {
  return document.querySelector<HTMLVideoElement>('video#core-video-shaka') ?? document.querySelector('video');
}

export const probe = {
  video, clocks,
  signals: () => ({countdown: countdown(), spinner: visible('loading-spinner')}),
};
