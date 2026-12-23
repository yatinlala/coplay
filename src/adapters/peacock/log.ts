// A debugging log of recent adapter observations and decisions. It contains only
// times, positions and labels.
export const trace: string[] = [];
export function note(what: string, ...numbers: (number | undefined)[]) {
  trace.push([Date.now() / 1000, ...numbers].map(n => n?.toFixed(2)).join(' ') + ' ' + what);
  if (trace.length > 2000) trace.splice(0, 500);
}

// The time of the last pause without a preceding click or key press. A headphone
// button can cause such a pause, and so can Peacock when it removes the video after
// an error.
let unexplained = -Infinity;
export const unexplainedPause = () => unexplained;
export function pausedUnexpectedly() { unexplained = performance.now(); }
