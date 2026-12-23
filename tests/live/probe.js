// Records candidate ad signals in the first Peacock player for `seconds` seconds. It
// never controls playback. URLs are reduced to a host and a path without identifiers.
const page = peacock()[0];
if (!page) throw new Error('Open an episode on Peacock first');
const requests = [];
const shape = url => {
  const {host, pathname} = new URL(url);
  return host + pathname.split('/').map(part => part.length > 24 || /[0-9a-f]{8}-/i.test(part) ? '*' : part.replace(/\d+/g, '#')).join('/');
};
const onRequest = request => {
  if (!['fetch', 'xhr', 'media'].includes(request.resourceType())) return;
  try { requests.push([Date.now(), request.method(), shape(request.url())]); } catch { /* Ignore URLs without a host. */ }
};
page.on('request', onRequest);
try {
  const recorded = await page.evaluate(async seconds => {
    const video = () => document.querySelector('video#core-video-shaka') ?? document.querySelector('video');
    const ranges = r => Array.from({length: r.length}, (_, i) => [r.start(i), r.end(i)]);
    // The player object is not global. Search the React state of the video's ancestors.
    function find() {
      const seen = new Set();
      let budget = 200000;
      for (let node = video(); node; node = node.parentElement) {
        const queue = Object.keys(node).filter(key => key.startsWith('__react')).map(key => [node[key], 0]);
        while (queue.length && budget-- > 0) {
          const [value, depth] = queue.shift();
          if (!value || typeof value !== 'object' || seen.has(value) || value instanceof Node || value === window) continue;
          seen.add(value);
          try {
            if (typeof value.getBufferedInfo === 'function' && typeof value.getManifest === 'function') return value;
            if (depth < 12) for (const key of Object.keys(value)) queue.push([value[key], depth + 1]);
          } catch { /* Some getters throw. */ }
        }
      }
      return undefined;
    }
    const player = find();
    const attempt = f => { try { return f(); } catch (error) { return `failed: ${error.name}`; } };
    const region = r => ({start: r.startTime, end: r.endTime, scheme: r.schemeIdUri});
    const shaka = player && {
      timelineRegions: attempt(() => player.getAllTimelineRegions?.().map(region)),
      emsgRegions: attempt(() => player.getAllEmsgRegions?.().map(region)),
      scte35: attempt(() => player.getAllScte35Events?.().map(region)),
      // A change of the timestamp offset marks a boundary between parts of the stream.
      parts: attempt(() => {
        const parts = [];
        const index = player.getManifest().variants.find(v => v.video?.segmentIndex)?.video.segmentIndex;
        for (const s of index ?? []) if (s && parts.at(-1)?.offset !== s.timestampOffset) parts.push({start: s.startTime, offset: s.timestampOffset});
        return parts;
      }),
    };
    const samples = [], events = [];
    const names = ['play', 'pause', 'seeking', 'seeked', 'waiting', 'playing', 'emptied', 'durationchange', 'resize', 'error'];
    const onEvent = event => { if (event.target === video()) events.push([Date.now(), event.type, video().currentTime]); };
    for (const name of names) document.addEventListener(name, onEvent, true);
    const listeners = ['timelineregionenter', 'timelineregionexit', 'scte35enter', 'scte35exit', 'adaptation'].map(name => {
      const listener = event => events.push([Date.now(), `shaka ${name}`, video()?.currentTime, event.detail && region(event.detail)]);
      player?.addEventListener?.(name, listener);
      return [name, listener];
    });
    let visible = '';
    for (const end = Date.now() + seconds * 1000; Date.now() < end;) {
      const v = video(), slider = document.querySelector('input[data-testid="scrubber-bar"]');
      const ids = [...new Set([...document.querySelectorAll('[data-testid]')]
        .filter(e => e.checkVisibility({visibilityProperty: true, opacityProperty: true})).map(e => e.dataset.testid))].sort().join(' ');
      samples.push({at: Date.now(), raw: v?.currentTime, duration: v?.duration, paused: v?.paused, seeking: v?.seeking, ready: v?.readyState,
        size: v && [v.videoWidth, v.videoHeight], buffered: v && ranges(v.buffered), slider: slider?.valueAsNumber, max: slider?.max,
        disabled: slider?.disabled, countdown: !!document.querySelector('[data-testid="countdown"]')?.checkVisibility(),
        ...(ids !== visible && {ids})});
      visible = ids;
      await new Promise(done => setTimeout(done, 100));
    }
    for (const name of names) document.removeEventListener(name, onEvent, true);
    for (const [name, listener] of listeners) player?.removeEventListener?.(name, listener);
    return {foundPlayer: !!player, shaka, samples, events};
  }, seconds);
  return JSON.stringify({...recorded, requests});
} finally {
  page.off('request', onRequest);
}
