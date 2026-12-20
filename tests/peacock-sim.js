// Runs inside the page. A scripted Peacock player in virtual time, following
// the recorded facts only. `who` separates Peacock, the user and the adapter.
export function installSim() {
  const realNow = performance.now.bind(performance);
  void realNow;
  let now = 1000, id = 0, tasks = [];
  performance.now = () => now;
  window.setTimeout = (f, ms = 0) => { tasks.push({id: ++id, at: now + Math.max(0, ms), f}); return id; };
  window.setInterval = (f, ms) => { const me = ++id; const run = () => { f(); if (!dead.has(me)) tasks.push({id: me, at: now + ms, f: run}); };
    tasks.push({id: me, at: now + ms, f: run}); return me; };
  const dead = new Set();
  window.clearTimeout = window.clearInterval = i => { dead.add(i); tasks = tasks.filter(t => t.id !== i); };
  const flush = async () => { for (let i = 0; i < 6; i++) await null; };
  window.advance = async ms => {
    const end = now + ms;
    await flush();
    while (true) {
      tasks.sort((a, b) => a.at - b.at || a.id - b.id);
      if (!tasks.length || tasks[0].at > end) break;
      const t = tasks.shift();
      now = Math.max(now, t.at);
      t.f();
      await flush();
    }
    now = end;
    await flush();
  };
  window.intervals = () => tasks.length;

  let open;
  window.createSim = options => {
    open?.player?.close();
    for (const t of tasks) dead.add(t.id);
    tasks = []; open = undefined;
    const o = {at: 100, playing: false, breaks: [], max: 600, lag: 0, zero: 400, wrong: 17, seekMs: 150, landDelay: 60,
      skipDelay: 10, tick: true, countdownLead: 0, flicker: 0, late: 0, ...options};
    document.body.innerHTML = '<div id="bar"></div><div id="cd"></div>';
    const v = document.createElement('video');
    v.id = 'core-video-shaka';
    document.body.prepend(v);
    const log = [], violations = [];
    let start = 0;
    const breaks = o.breaks.map(b => { const r = {watched: false, ads: 1, length: 60.06, ...b}; r.raw = b.at + start; start += r.length; return r; });
    // Landing in the first second of a watched break falls inside it.
    const raw = c => c + breaks.filter(b => c >= b.at + 1).reduce((s, b) => s + b.length, 0);
    const content = r => { let off = 0; for (const b of breaks) { if (r >= b.raw + b.length) off += b.length; else if (r >= b.raw) return b.at; } return r - off; };
    const duration = raw(o.max - .461);
    let t = raw(o.at), paused = !o.playing, seeking = null, ended = false, ad = null, landing, wrong = o.startWrong ?? 0, gone = false;
    let seq = 0, acting = 'adapter', readyState = 4;
    const fire = type => setTimeout(() => v.dispatchEvent(new Event(type)), 1);
    const inAd = () => !!ad || !!document.querySelector('[data-testid=countdown]');
    function guard(what) { log.push({now, who: acting, what}); if (acting === 'adapter' && inAd() && !(ad?.hidden && what.startsWith('slider'))) violations.push(what + ' during ad'); }
    function move(to) {
      t = Math.min(Math.max(0, to), duration); ended = false;
      const me = ++seq; seeking = me;
      fire('seeking');
      // Seen live: Peacock never loads a small piece missing just before its buffer.
      if (o.hole && to < o.hole) { if (to > o.hole - 1) return; o.hole = undefined; }
      setTimeout(() => { if (seeking === me) { seeking = null; fire('seeked'); } }, o.seekMs);
    }
    const def = (k, get, set) => Object.defineProperty(v, k, {configurable: true, get, set});
    def('currentTime', () => t, x => { guard('raw ' + x.toFixed(3)); move(x); });
    def('paused', () => paused); def('seeking', () => seeking !== null); def('ended', () => ended);
    def('buffered', () => ({length: 1, start: () => o.hole ?? 0, end: () => t + 30}));
    def('readyState', () => seeking ? 1 : readyState); def('duration', () => duration);
    v.play = async () => { guard('play'); if (paused) { paused = false; fire('play'); if (ad?.hidden) setTimeout(() => enter(ad.b), 60); } };
    v.pause = () => { guard('pause'); if (!paused) { paused = true; fire('pause'); } };
    let s, dragging = false, chosen;
    function slider(value) {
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
      if (ad?.hidden) { s.value = c; return; } // Seen live: ignored until play.
      wrong = 0;
      if (ad) { ad = null; landing = undefined; } // Unrecorded: assume a seek before the countdown calls the ad off.
      const from = content(t);
      const b = breaks.find(b => !b.watched && b.at <= c && b.at >= from - .01);
      if (b && !paused && o.late) { landing = c; ad = {b, n: 0, since: now}; s.value = c; const mine = ad; move(b.raw + .01);
        setTimeout(() => { if (ad === mine) enter(b); }, o.late); }
      // Seen live: a seek while paused can stop at the ad without any sign of it.
      else if (b && paused && o.quiet) { landing = c; ad = {b, n: 0, since: now, hidden: true}; s.value = c; move(b.raw + .01); }
      else if (b) { landing = c; enter(b); setTimeout(() => move(b.raw + .01), o.countdownLead); }
      else {
        // Seen live: the buttons move the video before the scrubber follows.
        const follow = () => { if (s?.isConnected) s.value = c; };
        if (o.uiLag && button) setTimeout(follow, o.uiLag); else follow();
        move(raw(c));
      }
    }
    function enter(b) {
      ad = {b, n: 0, since: now};
      s.remove();
      document.querySelector('#cd').innerHTML = '<div data-testid="countdown">Ad</div>';
    }
    function leave() {
      const b = ad.b; b.watched = true; ad = null;
      document.querySelector('#cd').innerHTML = '';
      const more = landing !== undefined && breaks.find(x => !x.watched && x.at > b.at && x.at <= landing);
      if (o.errorAfterAd) { setTimeout(() => { if (o.errorAfterAd === 'remove') v.remove(); }, 50); gone = true; return; }
      if (more) { setTimeout(() => { enter(more); move(more.raw + .01); }, o.flicker || 100); return; }
      const fresh = () => { slider(0); setTimeout(() => { wrong = o.wrong; if (!dragging) s.value = shown(); }, o.zero); };
      setTimeout(fresh, 150);
      if (landing !== undefined) { const to = landing; landing = undefined; setTimeout(() => move(raw(to)), o.landDelay); }
    }
    const shown = () => Math.max(0, Math.floor(content(t)) + wrong + ahead);
    let ahead = 0, prev = t, wrongSince = 0;
    slider(shown());
    setInterval(() => {
      const step = .01;
      if (!paused && !seeking && !ended) { t += step; if (t >= duration) { t = duration; ended = true; paused = true; fire('pause'); fire('ended'); } }
      if (ad) {
        const n = ad.b.length / ad.b.ads;
        const k = Math.floor((t - ad.b.raw) / n);
        // Seen live: the countdown vanished with 30 s or more of the ad left.
        if (o.hideAfter && t - ad.b.raw > o.hideAfter) document.querySelector('#cd').innerHTML = '';
        if (t >= ad.b.raw + ad.b.length - .001) leave();
        else if (k > ad.n) { // Next ad of the same break: the countdown flickers.
          ad.n = k; document.querySelector('#cd').innerHTML = '';
          if (o.flickerSlider) slider(0);
          setTimeout(() => { if (o.flickerSlider) s.remove(); if (ad) document.querySelector('#cd').innerHTML = '<div data-testid="countdown">Ad</div>'; }, o.flicker || 100);
        }
      } else if (!seeking && !paused) {
        const b = breaks.find(b => prev < b.raw && t >= b.raw && t < b.raw + .5);
        if (b && !b.watched) enter(b);
        else if (b) { const then = seq; setTimeout(() => { if (seq === then) move(b.raw + b.length + 1); }, o.skipDelay); }
      }
      if (!seeking) prev = t;
    }, 10);
    setInterval(() => {
      if (!s?.isConnected || dragging || ad) return;
      if (wrong && s.value !== '0') { wrongSince += 1; if (wrongSince > 19) wrong = wrongSince = 0; }
      ahead = paused && o.tick ? (ahead + 1) % 22 : 0;
      if (s.value !== '0' || !wrongPending()) s.value = shown();
    }, 1000);
    const wrongPending = () => s.value === '0' && content(t) > 2;
    const as = (who, f) => { const old = acting; acting = who; try { return f(); } finally { acting = old; } };
    const trusted = type => Object.assign(new Event(type, {bubbles: true}), {fake: true});
    return {
      v, log, violations, breaks, raw, content: () => content(t), time: () => t,
      silent: () => !ad && breaks.some(b => t > b.raw + .05 && t < b.raw + b.length - .05),
      hole: content => { o.hole = raw(content); },
      inAd, hidden: () => !!ad?.hidden, get paused() { return paused; }, seeking: () => seeking !== null, slider: () => s,
      // The player hops over a stall by itself while the scrubber has rounded up.
      stutter: by => { s.value = Math.ceil(content(t)); move(t + by); },
      rerender: () => slider(s.value),
      swap: () => { const n = document.createElement('video'); n.id = v.id; v.replaceWith(n); return n; },
      user: {
        play: () => as('user', () => { void v.play(); }), pause: () => as('user', () => v.pause()),
        pick: c => as('user', () => { // A real click on the slider: trusted events.
          s.dispatchEvent(trusted('mousedown')); s.value = c; s.dispatchEvent(trusted('input')); s.dispatchEvent(trusted('mouseup')); }),
        jump: d => as('user', () => { // Keyboard or +/-10 s button: no slider event, then an exact slider value.
          document.body.dispatchEvent(trusted('keydown'));
          const exact = Math.min(o.max - 1, Math.max(0, Math.floor(content(t) + d)));
          if (o.lag) setTimeout(() => go(exact, true), o.lag); else go(exact, true); }),
      },
    };
  };

  window.begin = async options => {
    const sim = createSim(options);
    const box = {sim, intents: [], bad: [], reads: 0};
    open = box;
    let done = false;
    const p = coplay.peacockPlayer().then(x => { box.player = x; done = true; }, e => { box.error = e.message; done = true; });
    for (let i = 0; i < 2000 && !done; i++) await advance(10);
    void p;
    if (!done) box.error = 'HUNG';
    box.player?.onIntent(i => box.intents.push({...i, now: performance.now() }));
    const look = () => {
      const r = box.player?.read();
      if (!r) return;
      if (r.phase === 'content' && r.ready && sim.inAd()) box.bad.push('content reported in an ad');
      if (r.phase === 'content' && r.ready && !sim.inAd()) {
        const error = r.position - sim.content();
        if (sim.silent() && !box.allowSilent) box.bad.push('in raw ad while content ' + r.position.toFixed(2));
        else if (Math.abs(error) > .15) box.bad.push(`position ${r.position.toFixed(2)} really ${sim.content().toFixed(2)}`);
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
