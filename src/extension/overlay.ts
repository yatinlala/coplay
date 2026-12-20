// A line of text over the video whenever the party is not simply in sync, so a
// wait doesn't look like a freeze. It never takes clicks.
const host = document.createElement('div');
const line = host.attachShadow({mode: 'open'}).appendChild(document.createElement('div'));
host.style.cssText = 'all:initial;position:fixed;inset:16px 0 auto;z-index:2147483647;pointer-events:none;text-align:center';
line.style.cssText = 'display:inline-block;max-width:80vw;padding:8px 16px;border-radius:99px;background:#131820e6;color:#eff4fc;font:600 15px/1.4 system-ui';
host.dataset.finger = '';
line.setAttribute('role', 'status');

let current = '';
let since = 0;
let shown = false;

// Call often. `brief` texts go away by themselves, and only follow a shown one.
export function overlay(text: string, brief: boolean, now = performance.now()) {
  if (text !== current) {
    current = text;
    since = now;
  }
  // Every seek loads for a moment. Only say so once it takes noticeably long.
  const show = !!text && (brief ? shown && now - since < 2500 : shown || now - since > 900);
  if (show) line.textContent = 'Finger · ' + text;
  // In full screen only the full-screen element's children are visible.
  const parent = document.fullscreenElement ?? document.documentElement;
  if (show && host.parentNode !== parent) parent.append(host);
  else if (!show) host.remove();
  shown = show;
}
