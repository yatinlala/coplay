// An event log for diagnosing failures. It remains in memory until the user saves a
// report. Never record pairing codes, addresses or video titles.
const limit = 4000;
export const events: string[] = [];

export function note(what: string) {
  events.push(`${new Date().toISOString()} ${what}`);
  if (events.length > limit) events.splice(0, limit / 4);
}

// Browser error messages can contain their input. IPv4 addresses are removed first, because
// an IPv6 address can end with one.
const private_ = [
  /\b\d{1,3}(?:\.\d{1,3}){3}\b/g, /(?<![\w:])::[a-f\d:]+/gi, /(?:COPLAY|FINGER)1:[\w-]+/g, /https?:\/\/\S+/g, /\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}(?:\.local)?\b/gi,
  /\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{0,4}|(?:[0-9a-f]{1,4}:)+:[0-9a-f:]+/gi,
];
export const redact = (text: string) => private_.reduce((rest, found) => rest.replace(found, '[removed]'), text);

// Export only scalar status fields, never the full pairing response or SDP.
const fields = new Set(['phase', 'path', 'rtt', 'away', 'error', 'ad', 'sync', 'syncError', 'lost',
  'ready', 'position', 'text', 'mode', 'rev', 'desired', 'playing', 'localAd', 'peerAd', 'offset', 'jitter']);

// `connection` contains the events of the offscreen document.
export function report(state: object, player: string[], connection: string[] = []) {
  const lines = (all: string[]) => all.map(redact);
  return {
    coplay: chrome.runtime.getManifest().version,
    chrome: /Chrome\/(\d+)/.exec(navigator.userAgent)?.[1] ?? '?',
    saved: new Date().toISOString(),
    state: Object.fromEntries(Object.entries(state)
      .filter(([key, value]) => fields.has(key) && ['string', 'number', 'boolean'].includes(typeof value))
      .map(([key, value]) => [key, typeof value === 'string' ? redact(value) : value])),
    events: lines([...events, ...connection].sort()), // Each event starts with its time.
    player: lines(player), // adapter log: seconds, positions and decisions
  };
}
