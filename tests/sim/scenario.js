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
