import { generator } from './random.js';

// All choices happen before the run. Removing an input cannot re-roll a fault.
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
  if (!ad) {
    let at = 6500;
    for (let i = 0; i < 6; i++) {
      at += Math.floor(user(1800));
      const side = user() < .5 ? 'host' : 'guest';
      const action = ['pause', 'play', 'seek'][Math.floor(user(3))];
      events.push({at, side, action, ...(action === 'seek' && {to: 40 + Math.floor(user(350))})});
    }
  }
  return {players, latency: 10 + Math.floor(net(150)), skew: Math.floor(player(100000)), events: events.sort((a,b) => a.at - b.at)};
}

// Delta debugging over absolute-time inputs, keeping the original failure ID.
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
