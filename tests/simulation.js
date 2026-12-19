import { synchronize } from '../src/sync/engine.ts';

export function party({ latency = 40, skew = 300000, playing = false, guestContent = 'movie' } = {}) {
  let now = 0;
  const queue = new Map();
  let id = 0;
  function after(ms, callback) {
    const key = ++id;
    queue.set(key, {at: now + ms, callback});
    return () => queue.delete(key);
  }
  async function advance(ms) {
    const end = now + ms;
    let budget = 100000;
    while (true) {
      let first;
      for (const [key, task] of queue) {
        if (task.at <= end && (!first || task.at < first.at)) first = {key, ...task};
      }
      if (!first) break;
      if (--budget === 0) throw new Error('Event loop did not settle');
      now = first.at;
      queue.delete(first.key);
      first.callback();
      await Promise.resolve();
    }
    now = end;
  }

  function video(contentId) {
    let position = 20;
    let since = 0;
    let listener;
    let cancelSeek;
    let stalled = 0;
    let rate = 1;
    let cancelRate;
    function update(changes) {
      position = player.read().position;
      since = now;
      Object.assign(player, changes);
    }
    function assertContent() {
      if (player.phase !== 'content') throw new Error('Ad or unknown video was controlled');
    }
    const player = {
      contentId, playing, ready: true, phase: 'content', seekDelay: 100,
      blocked: false, starts: [], seeks: [], pauses: [], adjusts: [],
      read() {
        const {contentId, phase, ready, playing} = player;
        const elapsed = playing && ready && phase === 'content' ? rate * (now - since) / 1000 : 0;
        return {contentId, phase, ready, playing, position: position + elapsed};
      },
      onIntent(fn) { listener = fn; return () => { listener = undefined; }; },
      async play() {
        assertContent();
        if (player.blocked) throw new Error('Autoplay denied');
        player.starts.push(now);
        update({playing: true});
      },
      pause() { assertContent(); player.pauses.push(now); update({playing: false}); },
      adjust(seconds) {
        assertContent();
        player.adjusts.push(seconds);
        cancelRate?.();
        update({});
        rate = seconds > 0 ? 1.08 : 0.92;
        cancelRate = after(Math.abs(seconds) / 0.08 * 1000, () => { update({}); rate = 1; });
      },
      cue(to, running) {
        // An unwatched break between here and there plays first, then lands.
        const from = player.read().position;
        if (player.breakAt && from < player.breakAt && to >= player.breakAt) {
          const at = player.breakAt;
          player.breakAt = undefined;
          if (!running) throw new Error('Ad would be left paused');
          update({playing: true});
          player.ad(player.adLength, to);
          player.crossed = at;
          return;
        }
        player.pause();
        player.seek(to);
      },
      // Ads run on their own; content resumes playing where it stopped.
      ad(ms, landing = player.read().position) {
        update({phase: 'ad'});
        position = landing;
        after(ms, () => update({phase: 'content'}));
      },
      seek(to) {
        assertContent();
        player.seeks.push(to);
        cancelSeek?.();
        update({ready: false});
        position = to;
        cancelSeek = after(Math.max(player.seekDelay, stalled - now), () => update({ready: true}));
      },
      // Native controls have already affected the element before the event arrives.
      user(action, to) {
        if (action === 'play') update({playing: true});
        if (action === 'pause') update({playing: false});
        if (action === 'seek') player.seek(to);
        listener?.({action, position: to});
      },
      // Seeking doesn't help while the connection is slow.
      buffer(ms) {
        stalled = now + ms;
        update({ready: false});
        after(ms, () => update({ready: true}));
      },
      drift(seconds) { position += seconds; },
    };
    return player;
  }

  const messages = [];
  function channel(from) {
    const link = {
      session: 'test-party',
      subscribe(receive, disconnect) {
        link.receive = receive;
        link.disconnect = disconnect;
        return () => { link.receive = link.disconnect = undefined; };
      },
      send(text) {
        const packet = JSON.parse(text);
        const deliver = () => link.other.receive?.(text);
        messages.push({from, packet, deliver});
        const delay = typeof latency === 'function' ? latency(messages.length, packet.message) : latency;
        after(delay, deliver);
      },
    };
    return link;
  }
  const host = video('movie');
  const guest = video(guestContent);
  host.link = channel('host');
  guest.link = channel('guest');
  host.link.other = guest.link;
  guest.link.other = host.link;
  host.engine = synchronize('host', host, host.link, {now: () => now, after});
  guest.engine = synchronize('guest', guest, guest.link, {now: () => now + skew, after});
  return {
    host, guest, advance, messages,
    drift: () => Math.abs(host.read().position - guest.read().position),
    disconnect() { host.link.disconnect?.(); guest.link.disconnect?.(); },
  };
}
