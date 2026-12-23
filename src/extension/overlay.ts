// Displays a line of text over the video while the party is not in sync, so that
// waiting is distinguishable from a frozen player. It never intercepts clicks.
const host = document.createElement('div');
const line = host.attachShadow({mode: 'open'}).appendChild(document.createElement('div'));
host.style.cssText = 'all:initial;position:fixed;inset:16px 0 auto;z-index:2147483647;pointer-events:none;text-align:center';
line.style.cssText = 'display:inline-block;max-width:80vw;padding:8px 16px;border-radius:99px;background:#131820e6;color:#eff4fc;font:600 15px/1.4 system-ui';
host.dataset.coplay = '';
line.setAttribute('role', 'status');

let current = '';
let since = 0;
let shown = false;

// Call this function repeatedly. A `brief` text disappears after a short time and is
// displayed only if another text was already visible.
export function overlay(text: string, brief: boolean, now = performance.now()) {
  if (text !== current) {
    current = text;
    since = now;
  }
  // Every seek loads briefly. Display the text only after a noticeable delay.
  const show = !!text && (brief ? shown && now - since < 2500 : shown || now - since > 900);
  if (show) line.textContent = 'Coplay · ' + text;
  // In full screen, only descendants of the full-screen element are visible.
  const parent = document.fullscreenElement ?? document.documentElement;
  if (show && host.parentNode !== parent) parent.append(host);
  else if (!show) host.remove();
  shown = show;
}
