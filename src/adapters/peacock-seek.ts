// Content seconds, not HTMLMediaElement.currentTime. Peacock commits the
// range input on mouseup. The caller must wait for the video to settle.
export function seekPeacock(seconds: number) {
  const slider = document.querySelector<HTMLInputElement>('input[type="range"][data-testid="scrubber-bar"]');
  const ad = document.querySelector('[data-testid="countdown"]');
  if (!slider || slider.disabled || ad?.checkVisibility({visibilityProperty: true, opacityProperty: true})) {
    throw new Error('Peacock content controls unavailable');
  }
  if (!Number.isFinite(seconds) || seconds < 0 || !slider.max || seconds > Number(slider.max)) {
    throw new Error('Invalid Peacock content position');
  }
  slider.dispatchEvent(new MouseEvent('mousedown', {bubbles: true}));
  slider.valueAsNumber = Math.round(seconds);
  slider.dispatchEvent(new Event('input', {bubbles: true}));
  slider.dispatchEvent(new MouseEvent('mouseup', {bubbles: true}));
}
