import { generator } from './random.js';

// All random choices are made before the run, so removing an input cannot change a
// fault.
export function scenario(seed) {
  const user = generator(seed), net = generator(seed ^ 0x71bc), player = generator(seed ^ 0xb091);
  const ad = seed % 3 === 0;
  const players = ['host', 'guest'].map((side, i) => ({
    at: 20, seekMs: 50 + Math.floor(player(250)),
    breaks: ad && (i === seed % 2 || seed % 4 === 0) ? [{at: 28, length: 3 + Math.floor(player(10))}] : [],
  }));
  const events = [{at: 5000, side: 'host', action: 'play'}];
  const cut = 7000 + Math.floor(net(3500));
  events.push({at: cut, action: 'outage', ms: 500 + Math.floor(net(9500))});
  if (ad && seed % 2) {
    // A player stalls immediately before a natural break while the link is
    // interrupted.
    const side = user() < .5 ? 'host' : 'guest';
    events.push({at: 10500, side, action: 'buffer', ms: 300 + Math.floor(user(3300))});
    for (const p of players) {
      p.hideAfter = 2;
      p.zero = 150 + Math.floor(player(800));
    }
  } else if (!ad && seed % 4 === 1) {
    // Both paused players issue competing seeks. Vary which seek reaches the host
    // first.
    events.length = 0;
    events.push({at: cut, action: 'outage', ms: 3000});
    const guest = cut + 300;
    events.push({at: guest, side: 'guest', action: 'seek', to: 200 + Math.floor(user(100))},
      {at: guest + (user() < .5 ? 100 : 3900), side: 'host', action: 'seek', to: 40 + Math.floor(user(100))});
  } else if (!ad) {
    let at = 6500;
    for (let i = 0; i < 6; i++) {
      at += Math.floor(user(1800));
      const side = user() < .5 ? 'host' : 'guest';
      const action = ['pause', 'play', 'seek'][Math.floor(user(3))];
      events.push({at, side, action, ...(action === 'seek' && {to: 40 + Math.floor(user(350))})});
    }
  }
  return {ordered: !ad, players, latency: 10 + Math.floor(net(150)), skew: Math.floor(player(100000)), events: events.sort((a,b) => a.at - b.at)};
}

// Players with an ad map. The breaks differ on each side, and most inputs are placed near
// the estimated time of a break. `assist` presses play when an ad remains paused, because
// the extension must not resume it.
export function adMap(seed) {
  const r = generator(seed ^ 0x3ad5);
  const int = (low, high) => low + Math.floor(r(high - low + 1));
  const chance = p => r() < p;
  const any = list => list[int(0, list.length - 1)];
  const either = () => any(['host', 'guest']);
  const positions = [];
  for (let at = int(24, 34), n = int(1, 3); n--; at += int(26, 45)) positions.push(at + (chance(.5) ? int(1, 99) / 100 : 0));
  const breaks = (shift = 0) => positions.map(at => {
    const ads = Array.from({length: int(1, 3)}, () => any([6.006, 10.01, 15.015]));
    const length = Math.round(ads.reduce((a, b) => a + b, 0) * 1000) / 1000;
    const omitted = chance(.2) ? [15.015] : [];
    return {at: at + shift, length, ads: ads.length, listed: chance(.1) ? [47] : [...omitted, ...ads]};
  });
  const players = [0, 1].map(i => ({
    inserted: true, at: 20 + (i && chance(.2) ? any([-12, -5, -1, 1, 60, 200]) : 0), seekMs: int(50, 300), zero: int(150, 950),
    breaks: breaks(chance(.2) ? any([-2, -1, -.5, .5, 1, 2]) : 0),
    ...(chance(.2) && {lengthsAfter: any([1000, 1000, 3000, 15000])}),
    ...(chance(.3) && {hideAfter: int(4, 8)}),
    ...(chance(.3) && {late: int(100, 900)}),
    ...(chance(.3) && {countdownLead: int(100, 900)}),
    ...(chance(.15) && {quiet: true}),
    ...(chance(.3) && {uiLag: int(100, 500)}),
    ...(chance(.3) && {lag: int(20, 150)}),
  }));
  const target = () => chance(.75) ? Math.max(0, Math.floor(any(positions)) + int(-2, 3)) : int(5, 130);
  const input = at => {
    const side = either();
    switch (any(['seek', 'seek', 'seek', 'pause', 'pause', 'play', 'jump', 'buffer', 'outage', 'replace'])) {
      case 'seek': return [{at, side, action: 'seek', to: target()}];
      case 'pause': return [{at, side, action: 'pause'},
        ...(chance(.7) ? [{at: at + int(200, 5000), side: chance(.6) ? side : either(), action: 'play'}] : [])];
      case 'play': return [{at, side, action: 'play'}];
      case 'jump': return [{at, side, action: 'jump', by: any([-30, -10, 10, 10, 30])}];
      case 'buffer': return [{at, side, action: 'buffer', ms: int(200, 4500)}];
      case 'outage': return [{at, action: 'outage', ms: int(500, 12000)}];
      case 'replace': return [{at, side, action: 'replace', by: any([-1, .7]), breaks: breaks()}];
    }
  };
  const events = [{at: 5000, side: either(), action: 'play'}];
  let time = 5300, from = 20;
  for (const [i, at] of positions.entries()) {
    const start = time + (at - from) * 1000, length = Math.max(...players.map(p => p.breaks[i].length)) * 1000;
    for (let n = int(i ? 0 : 1, 2); n--;) {
      const near = any([int(-2500, 0), int(-300, 1500), int(0, length), length + int(-500, 2500)]);
      events.push(...input(Math.max(5500, Math.round(start + near))));
    }
    time = start + length + 1000;
    from = at;
  }
  return {assist: true, players, latency: int(10, 160), skew: int(0, 100000), events: events.sort((a, b) => a.at - b.at)};
}

// Applies delta debugging to inputs with absolute times and preserves the original
// failure ID.
export async function shrink(input, id, run) {
  let events = input.events;
  for (let size = events.length; size; size = Math.floor(size / 2)) {
    for (let i = 0; i + size <= events.length;) {
      const smaller = events.toSpliced(i, size);
      if ((await run({...input, events: smaller})).failure === id) events = smaller;
      else i++;
    }
  }
  return {...input, events};
}
