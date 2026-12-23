import { scheduler } from './clock.js';

export async function setupPlayer(page) {
  await page.addScriptTag({content: `(${installSim})((${scheduler})(1000))`});
}

// Runs inside the page. Simulates a Peacock player in virtual time and reproduces
// only recorded behavior. `who` distinguishes actions by Peacock, the user and the
// adapter.
export function installSim(clock, skew = 0) {
  performance.now = () => clock.now() + skew;
  // Chrome runs the timers of a hidden tab once per second. `throttle` applies this to the
  // adapter only. The simulated player continues at full speed.
  let throttle = false;
  window.hideTab = hidden => { throttle = hidden; };
  window.setTimeout = (f, ms) => {
    const handle = {};
    handle.task = clock.timer(() => { if (throttle) handle.task = clock.timer(f, 1000 - clock.now() % 1000); else f(); }, ms);
    return handle;
  };
  window.setInterval = (f, ms) => {
    let second = -1;
    return {task: clock.timer(() => {
      const now = Math.floor(clock.now() / 1000);
      if (throttle && now === second) return;
      second = now;
      f();
    }, ms, ms)};
  };
  window.clearTimeout = window.clearInterval = handle => { if (handle?.task) clock.cancel(handle.task); };
  const setTimeout = clock.timer, setInterval = (f, ms) => clock.timer(f, ms, ms), clearInterval = clock.cancel;
  window.advance = clock.advance;
  let open, background, publish;
  const maps = []; // The page publishes the maps of all videos that it has loaded.
  document.addEventListener('coplay-maps-request', () => publish?.());
  window.createSim = options => {
    open?.player?.close();
    background ??= clock.tasks(); // The adapter follows the page across players.
    if (open) clock.clear(background);
    open = undefined;
    const o = {at: 100, playing: false, breaks: [], max: 600, lag: 0, zero: 400, wrong: 17, seekMs: 150, landDelay: 60,
      skipDelay: 10, tick: true, countdownLead: 0, flicker: 0, late: 0, replay: 1, ...options};
    document.body.innerHTML = '<div id="bar"></div><div id="cd"></div>';
    const v = document.createElement('video');
    v.id = 'core-video-shaka';
    document.body.prepend(v);
    const log = [], violations = [];
    // Observed live: with an ad map (`inserted`), a break is added to raw time when it
    // plays. Without one, every break is in raw time from the start.
    const breaks = o.breaks.map(b => ({watched: false, ads: 1, length: 60.06, ...b, base: b.at}));
    for (const b of breaks) {
      b.listed ??= [...b.omitted ?? [], b.length];
      b.inserted = !o.inserted || b.watched;
      const before = () => breaks.filter(x => x.base < b.base && x.inserted);
      // Observed live: Peacock calculates the start of a break from the listed ads, so an
      // omitted ad delays the later breaks.
      const delayed = () => b.base + (o.inserted ? before().reduce((s, x) => s + x.listed.reduce((a, c) => a + c, 0) - x.length, 0) : 0);
      Object.defineProperty(b, 'at', {get: () => b.fixed ?? delayed()});
      Object.defineProperty(b, 'raw', {get: () => b.at + before().reduce((s, x) => s + x.length, 0)});
    }
    const insert = b => { b.fixed ??= b.at; b.inserted = b.watched = true; };
    // With an ad map, a seek to just before a watched break lands at its end instead.
    const raw = c => o.inserted ? (c = breaks.find(b => b.inserted && c < b.at && c > b.at - .92)?.at ?? c) + breaks.filter(b => b.inserted && c >= b.at).reduce((s, b) => s + b.length, 0)
      : c + breaks.filter(b => c >= b.at + 1).reduce((s, b) => s + b.length, 0);
    const content = r => { let off = 0; for (const b of breaks) { if (!b.inserted) continue; if (r >= b.raw + b.length) off += b.length; else if (r >= b.raw) return b.at; } return r - off; };
    const full = o.max - .461, end = () => raw(full);
    let t = raw(o.at), low = Math.max(0, t - 5), high = t + 28;
    // Observed live: the duration initially includes only the content and the first ad
    // before it. It grows as the video loads.
    const opening = breaks.find(b => b.at === 0);
    const duration = () => o.inserted ? Math.max(full + (opening ? opening.listed[0] : 0), Math.min(high, end())) : end();
    if (o.inserted) {
      const lengths = performance.now() + (o.lengthsAfter ?? 0);
      maps.push(() => ({id: map.id, duration: full,
        // Observed live: Peacock can omit a listed ad.
        breaks: breaks.map(({base, listed}) => ({at: base, ...(performance.now() >= lengths && {ads: listed})}))}));
      const map = {id: maps.length};
      publish = () => document.dispatchEvent(new CustomEvent('coplay-maps', {detail: JSON.stringify(maps.map(map => map()))}));
      publish();
      if (o.lengthsAfter) setTimeout(publish, o.lengthsAfter);
    } else publish = undefined;
    let paused = !o.playing, seeking = null, ended = false, ad = null, landing, wrong = o.startWrong ?? 0, gone = false;
    let seq = 0, acting = 'adapter', readyState = 4;
    const fire = type => setTimeout(() => v.dispatchEvent(new Event(type)), 1);
    const inAd = () => !!ad || !!document.querySelector('[data-testid=countdown]');
    function guard(what) { log.push({now: performance.now(), who: acting, what}); if (acting === 'adapter' && inAd() && !(ad?.hidden && what.startsWith('slider'))) violations.push(what + ' during ad'); }
    function move(to, direct) {
      if (o.inserted) {
        const b = !ad && breaks.find(b => b.inserted && to > b.raw - .92 && to < b.raw + b.length - .001);
        if (b) to = b.raw + b.length + (direct ? .5 : 0);
        // Observed live: a seek beyond the current duration lands a few seconds early.
        if (!direct && !ad && to > duration() + .001 && to < end()) to = Math.max(to - 4.6, ...breaks.filter(b => b.inserted && b.raw < to).map(b => b.raw + b.length));
      }
      t = Math.min(Math.max(0, to), direct ? duration() : end()); ended = false;
      const me = ++seq; seeking = me;
      fire('seeking');
      if (o.inserted && (t < low || t > high)) {
        if (direct) return; // Observed live: a direct seek outside the buffer never completes.
        low = Math.max(0, t - .5, ...breaks.filter(b => b.inserted && b.raw + b.length <= t).map(b => b.raw + b.length)); high = t + 28;
      }
      // Observed live: Peacock never loads a short missing segment immediately
      // before its buffer.
      if (o.hole && to < o.hole) { if (to > o.hole - 1) return; o.hole = undefined; }
      setTimeout(() => { if (seeking === me) { seeking = null; fire('seeked'); } }, o.seekMs);
    }
    const def = (k, get, set) => Object.defineProperty(v, k, {configurable: true, get, set});
    let rate = 1;
    def('playbackRate', () => rate, x => { if (x !== 1) guard('rate ' + x); rate = x; });
    def('currentTime', () => t, x => { guard('raw ' + x.toFixed(3)); move(x, true); });
    def('paused', () => paused); def('seeking', () => seeking !== null); def('ended', () => ended);
    def('buffered', () => ({length: 1, start: () => o.hole ?? (o.inserted ? low : 0), end: () => o.inserted ? high : t + 30}));
    def('readyState', () => seeking ? 1 : readyState); def('duration', duration);
    v.play = async () => { guard('play'); if (paused) { paused = false; fire('play'); if (ad?.hidden) setTimeout(() => enter(ad.b), 60); } };
    v.pause = () => { guard('pause'); if (!paused) { paused = true; fire('pause'); } };
    let s, dragging = false, chosen, early, disposed = false;
    function slider(value) {
      if (disposed) return;
      s?.remove();
      s = document.createElement('input');
      s.type = 'range'; s.dataset.testid = 'scrubber-bar'; s.min = 0; s.max = o.max; s.value = value;
      s.addEventListener('mousedown', () => { dragging = true; });
      s.addEventListener('input', () => { chosen = s.valueAsNumber; });
      s.addEventListener('mouseup', () => { dragging = false; const c = chosen; guard('slider ' + c);
        if (o.lag) setTimeout(() => go(c), o.lag); else go(c); });
      document.querySelector('#bar').append(s);
    }
    function go(c, button) {
      if (gone) return;
      // Observed live while paused: after a seek that landed early, Peacock ignores the same
      // second because the scrubber already displays it.
      if (paused && early === c) return;
      early = undefined;
      if (ad?.hidden) { s.value = c; return; } // Observed live: the ad ignores seeks until the user presses play.
      wrong = 0;
      if (ad) { ad = null; landing = undefined; } // Not recorded: assume that a seek before the countdown cancels the ad.
      const from = content(t);
      // Observed live: a seek across several breaks plays only the last one.
      const crossed = breaks.filter(b => !b.watched && b.at <= c && b.at >= from - .01), b = o.inserted ? crossed.at(-1) : crossed[0];
      // Observed live: a seek from a later position to just after the start of an unplayed
      // break also plays its ads. The countdown appears about 0.35 s after the seek.
      const near = !b && o.inserted && breaks.find(b => !b.watched && !b.inserted && from > c && c >= b.at && c < b.at + o.replay);
      if (near) {
        insert(near); landing = c; ad = {b: near, n: 0, since: performance.now()}; s.value = c; const mine = ad;
        move(near.raw + Math.max(.5, c - near.at));
        const show = () => { if (ad === mine) { if (seeking || paused) setTimeout(show, 50); else setTimeout(() => { if (ad === mine) enter(near); }, 350); } };
        show();
        return;
      }
      if (b && o.inserted) insert(b);
      if (b && !paused && o.late) { landing = c; ad = {b, n: 0, since: performance.now()}; s.value = c; const mine = ad; move(b.raw + .01);
        setTimeout(() => { if (ad === mine) enter(b); }, o.late); }
      // Observed live: a seek while paused can stop at an ad without any visible
      // sign.
      else if (b && paused && o.quiet) { landing = c; ad = {b, n: 0, since: performance.now(), hidden: true}; s.value = c; move(b.raw + .01); }
      else if (b) { landing = c; enter(b); setTimeout(() => move(b.raw + .01), o.countdownLead); }
      else {
        // Observed live: the buttons move the video before the scrubber updates.
        const follow = () => { if (s?.isConnected) s.value = c; };
        if (o.uiLag && button) setTimeout(follow, o.uiLag); else follow();
        const to = raw(c);
        move(to);
        if (o.inserted && t < to - 1) early = c;
      }
    }
    // Observed live: the countdown shows the seconds until the end of the whole break. It
    // continues while the ad is stalled.
    const remaining = b => o.inserted ? Math.max(0, Math.ceil(b.length - (ad?.shown ?? 0))) : 'Ad';
    function enter(b) {
      if (disposed) return;
      if (o.inserted) insert(b);
      ad = {b, n: 0, since: performance.now()};
      s.remove();
      document.querySelector('#cd').innerHTML = `<div data-testid="countdown">${remaining(b)}</div>`;
    }
    function leave() {
      const b = ad.b; b.watched = true; ad = null;
      document.querySelector('#cd').innerHTML = '';
      const more = !o.inserted && landing !== undefined && breaks.find(x => !x.watched && x.at > b.at && x.at <= landing);
      if (o.errorAfterAd) { setTimeout(() => { if (o.errorAfterAd === 'remove') v.remove(); }, 50); gone = true; return; }
      if (more) { setTimeout(() => { enter(more); move(more.raw + .01); }, o.flicker || 100); return; }
      const fresh = () => { slider(0); setTimeout(() => { wrong = o.wrong; if (!dragging) s.value = shown(); }, o.zero); };
      setTimeout(fresh, 150);
      if (landing !== undefined) { const to = landing; landing = undefined; setTimeout(() => move(raw(to)), o.landDelay); }
    }
    const shown = () => Math.max(0, Math.floor(content(t)) + wrong + ahead);
    let ahead = 0, prev = t, wrongSince = 0;
    slider(shown());
    const playback = setInterval(() => {
      if (ad && !paused && !seeking) ad.shown = (ad.shown ?? 0) + .01;
      if (readyState < 3) return;
      if (seeking === null) high = Math.max(high, t + 28);
      const step = .01 * v.playbackRate;
      if (!paused && !seeking && !ended) { t += step; high = Math.max(high, t + 28); if (t >= end()) { t = end(); ended = true; paused = true; fire('pause'); fire('ended'); } }
      if (ad) {
        const text = document.querySelector('#cd [data-testid=countdown]');
        if (text && t >= ad.b.raw) text.textContent = remaining(ad.b);
        const n = ad.b.length / ad.b.ads;
        const k = Math.floor((t - ad.b.raw) / n);
        // Observed live: the countdown disappeared 30 s or more before the ad ended.
        if (o.hideAfter && t - ad.b.raw > o.hideAfter) document.querySelector('#cd').innerHTML = '';
        if (t >= ad.b.raw + ad.b.length - .001) leave();
        else if (k > ad.n) { // The next ad of the same break starts, and the countdown disappears briefly.
          ad.n = k; document.querySelector('#cd').innerHTML = '';
          if (o.flickerSlider) slider(0);
          setTimeout(() => { if (o.flickerSlider) s.remove(); if (ad) document.querySelector('#cd').innerHTML = `<div data-testid="countdown">${remaining(ad.b)}</div>`; }, o.flicker || 100);
        }
      } else if (!seeking && !paused) {
        const b = breaks.find(b => prev < b.raw && t >= b.raw && t < b.raw + .5);
        if (b && !b.watched) enter(b);
        else if (b) { const then = seq; setTimeout(() => { if (seq === then) move(b.raw + b.length + 1); }, o.skipDelay); }
      }
      if (!seeking) prev = t;
    }, 10);
    const display = setInterval(() => {
      if (!s?.isConnected || dragging || ad) return;
      if (wrong && s.value !== '0') { wrongSince += 1; if (wrongSince > 19) wrong = wrongSince = 0; }
      ahead = paused && o.tick ? (ahead + 1) % 22 : 0;
      if (s.value !== '0' || !wrongPending()) s.value = shown();
    }, 1000);
    const wrongPending = () => s.value === '0' && content(t) > 2;
    const as = (who, f) => { const old = acting; acting = who; try { return f(); } finally { acting = old; } };
    const trusted = type => Object.assign(new Event(type, {bubbles: true}), {fake: true});
    return {
      inserted: o.inserted, v, log, violations, breaks, raw, content: () => content(t), time: () => t,
      silent: () => !ad && breaks.some(b => b.inserted && t > b.raw + .05 && t < b.raw + b.length - .05),
      buffer(ms) {
        readyState = 2;
        fire('waiting');
        setTimeout(() => { readyState = 4; fire('canplay'); }, ms);
      },
      dispose() { disposed = true; clearInterval(playback); clearInterval(display); v.remove(); },
      // Plays the watched breaks before the adapter attaches.
      async history() {
        const watched = breaks.filter(b => b.watched), was = paused;
        for (const b of watched) { b.inserted = false; b.fixed = undefined; }
        paused = true;
        for (const b of watched) {
          enter(b); t = b.raw + .01;
          await clock.advance(100);
        }
        ad = null; paused = was; prev = t = raw(o.at); low = Math.max(0, t - 5); high = t + 28;
        document.querySelector('#cd').innerHTML = '';
        slider(shown());
      },
      hole: content => { o.hole = raw(content); },
      inAd, hidden: () => !!ad?.hidden, get paused() { return paused; }, seeking: () => seeking !== null, slider: () => s,
      // The player skips over a stall automatically while the scrubber value is
      // rounded up.
      stutter: by => { s.value = Math.ceil(content(t)); move(t + by); },
      rerender: () => slider(s.value),
      swap: () => { const n = document.createElement('video'); n.id = v.id; v.replaceWith(n); return n; },
      user: {
        play: () => as('user', () => { document.body.dispatchEvent(trusted('mouseup')); void v.play(); }),
        pause: () => as('user', () => { document.body.dispatchEvent(trusted('mouseup')); v.pause(); }),
        pick: c => as('user', () => { // A click on the slider produces trusted events.
          s.dispatchEvent(trusted('mousedown')); s.value = c; s.dispatchEvent(trusted('input')); s.dispatchEvent(trusted('mouseup')); }),
        jump: d => as('user', () => { // A keyboard shortcut or ±10 s button produces no slider event, then an exact slider value.
          document.body.dispatchEvent(trusted('keydown'));
          const exact = Math.min(o.max - 1, Math.max(0, Math.floor(content(t) + d)));
          if (o.lag) setTimeout(() => go(exact, true), o.lag); else go(exact, true); }),
      },
    };
  };

  window.begin = async options => {
    const sim = createSim({...window.simDefaults, ...options});
    if (sim.inserted) await sim.history();
    const box = {sim, intents: [], bad: [], reads: 0};
    open = box;
    let done = false;
    const p = coplay.peacockPlayer().then(x => { box.player = x; done = true; }, e => { box.error = e.message; done = true; });
    for (let i = 0; i < 2000 && !done; i++) await advance(10);
    void p;
    if (!done) box.error = 'HUNG';
    box.player?.onIntent(i => box.intents.push({...i, now: performance.now() }));
    const breaksNear = c => sim.breaks.some(b => c > b.at - 1 && c < b.at + .1);
    const look = () => {
      const r = box.player?.read();
      if (!r) return;
      if (r.phase === 'content' && r.ready && sim.inAd()) box.bad.push('content reported in an ad');
      if (r.phase === 'content' && r.ready && !sim.inAd()) {
        const error = r.position - sim.content();
        if (sim.silent() && !box.allowSilent) box.bad.push('in raw ad while content ' + r.position.toFixed(2));
        // The video cannot stop just before a break in the ad map.
        const limit = sim.inserted && breaksNear(r.position) ? .5 : .15;
        if (!sim.silent() && Math.abs(error) > limit) box.bad.push(`position ${r.position.toFixed(2)} really ${sim.content().toFixed(2)}`);
      }
    };
    box.run = async ms => { for (let i = 0; i < ms; i += 10) { await advance(10); look(); } };
    box.until = async (f, ms = 100000) => { for (let i = 0; i < ms; i += 10) { if (f(box.player.read())) return i; await advance(10); look(); } return 'TIMEOUT'; };
    box.content = ms => box.until(r => r.phase === 'content' && r.ready, ms);
    box.ad = ms => box.until(r => r.phase === 'ad', ms);
    box.end = extra => ({error: box.error, intents: box.intents.map(({now: _, ...i}) => i), bad: [...new Set(box.bad)].slice(0, 5), violations: sim.violations,
      state: box.player?.read(), real: sim.content(), paused: sim.paused, silent: sim.silent(), ...extra});
    return box;
  };
}
