import { contentSlider } from './dom.ts';

// The position is in content seconds, unlike HTMLMediaElement.currentTime. Peacock
// commits the range input on mouseup. The caller must wait for the video to settle.
export function seekPeacock(seconds: number) {
  const slider = contentSlider();
  if (!slider) {
    throw new Error('Peacock content controls unavailable');
  }
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > Number(slider.max)) {
    throw new Error('Invalid Peacock content position');
  }
  slider.dispatchEvent(new MouseEvent('mousedown', {bubbles: true}));
  const target = Math.round(seconds);
  // React ignores input events that leave the value unchanged.
  if (slider.valueAsNumber === target) {
    slider.valueAsNumber = target > 0 ? target - 1 : 1;
    slider.dispatchEvent(new Event('input', {bubbles: true}));
  }
  slider.valueAsNumber = target;
  slider.dispatchEvent(new Event('input', {bubbles: true}));
  slider.dispatchEvent(new MouseEvent('mouseup', {bubbles: true}));
}
