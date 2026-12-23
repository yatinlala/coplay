import type { AdMap } from '../adapters/peacock/map.ts';

// Runs in the page's own JavaScript context, because a content script cannot read
// Peacock's responses. It copies the ad breaks from each stream description and never
// changes a request or a response. See docs/peacock.md.
type Break = AdMap['breaks'][number] & {id: string};
const maps: {id: number; duration: number; breaks: Break[]}[] = [];
let count = 0;
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;

// Adds the ads of a response to the breaks with the same IDs.
function addAds(breaks: Break[], targets: any) {
  for (const b of breaks) {
    const assets = targets?.[b.id]?.assets;
    if (!Array.isArray(assets)) continue;
    const ads = assets.map(asset => asset?.duration);
    if (ads.every(finite)) b.ads = ads;
  }
}

// Peacock includes the ads in the stream description or requests them separately.
function add(body: any) {
  if (body?.targetIds) {
    // The description of the next video can arrive before the ads of the current one.
    const map = maps.filter(map => map.breaks.some(b => body.targetIds[b.id])).at(-1);
    if (map) addAds(map.breaks, body.targetIds);
    return !!map;
  }
  const [period, ...others] = body?.periods ?? [];
  const sgai = period?.events?.sgai;
  if (!sgai || others.length || period.start || !finite(period.duration)) return false;
  const breaks: Break[] = [];
  for (const {id, presentationTime: at, spliceStrategy} of sgai.opportunities ?? []) {
    if (spliceStrategy !== 'insert' || !finite(at)) return false;
    breaks.push({id: String(id), at});
  }
  for (const {adsResponse} of sgai.resolved ?? []) addAds(breaks, adsResponse?.targetIds);
  maps.push({id: ++count, duration: period.duration, breaks: breaks.sort((a, b) => a.at - b.at)});
  if (maps.length > 8) maps.shift();
  return true;
}

function publish() {
  const plain = maps.map(map => ({...map, breaks: map.breaks.map(({at, ads}) => ({at, ads}))}));
  document.dispatchEvent(new CustomEvent('coplay-maps', {detail: JSON.stringify(plain)}));
}

function read(this: XMLHttpRequest) {
  try {
    const type = this.getResponseHeader('content-type') ?? '';
    if (!type.includes('psf+json') && !/\/ads\.json(\?|$)/.test(this.responseURL)) return;
    const {response} = this;
    if (add(typeof response === 'string' ? JSON.parse(response)
      : response instanceof ArrayBuffer ? JSON.parse(new TextDecoder().decode(response)) : response)) publish();
  } catch { /* An unknown format is equivalent to a missing map. */ }
}

// A proxy keeps the name, length and source text of the native method. A page can open one
// request several times, but the same listener is added only once.
XMLHttpRequest.prototype.open = new Proxy(XMLHttpRequest.prototype.open, {
  apply(open, request: XMLHttpRequest, args) {
    const result = Reflect.apply(open, request, args);
    request.addEventListener('load', read);
    return result;
  },
});
document.addEventListener('coplay-maps-request', publish);
