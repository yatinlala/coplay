// What happened, for finding out why something went wrong. Kept in memory only,
// until someone saves it. Never put codes, addresses or video names in here.
const limit = 4000;
const events: string[] = [];

export function note(what: string) {
  events.push(`${new Date().toISOString()} ${what}`);
  if (events.length > limit) events.splice(0, limit / 4);
}

// Browser error messages can quote what they were given.
const private_ = [
  /(?<![\w:])::[a-f\d:]+/gi, /(?:COPLAY|FINGER)1:[\w-]+/g, /https?:\/\/\S+/g, /\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}(?:\.local)?\b/gi,
  /\b\d{1,3}(?:\.\d{1,3}){3}\b/g, /\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{0,4}|(?:[0-9a-f]{1,4}:)+:[0-9a-f:]+/gi,
];
export const redact = (text: string) => private_.reduce((rest, found) => rest.replace(found, '[removed]'), text);

// Only scalar status fields. Never export the full pairing response or SDP.
const fields = new Set(['phase', 'path', 'rtt', 'away', 'error', 'ad', 'sync', 'syncError', 'lost',
  'ready', 'position', 'text', 'mode', 'rev', 'desired', 'playing', 'localAd', 'peerAd', 'offset', 'jitter']);

export function report(state: object, player: string[]) {
  const lines = (all: string[]) => all.map(redact);
  return {
    coplay: chrome.runtime.getManifest().version,
    chrome: /Chrome\/(\d+)/.exec(navigator.userAgent)?.[1] ?? '?',
    saved: new Date().toISOString(),
    state: Object.fromEntries(Object.entries(state)
      .filter(([key, value]) => fields.has(key) && ['string', 'number', 'boolean'].includes(typeof value))
      .map(([key, value]) => [key, typeof value === 'string' ? redact(value) : value])),
    events: lines(events),
    player: lines(player), // the adapter's: seconds, positions, decision
  };
}
