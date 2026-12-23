// Simulates a Chrome port between a page and the offscreen document. Messages are copied, keep
// their order and wait for the first listener. `enter(name, fn)` runs a listener in the context
// of its side.
export function channel(enter = (_, fn) => fn) {
  const side = name => ({name, queue: [], disconnect: []});
  const a = side('tab'), b = side('hub');
  let open = true;
  function deliver(to) {
    while (to.listener && to.queue.length) enter(to.name, to.listener)(to.queue.shift());
  }
  const port = (own, other) => ({
    postMessage(message) {
      if (!open) throw new Error('Attempting to use a disconnected port object');
      other.queue.push(structuredClone(message));
      queueMicrotask(() => deliver(other));
    },
    onMessage: {addListener: fn => { own.listener = fn; queueMicrotask(() => deliver(own)); }},
    onDisconnect: {addListener: fn => own.disconnect.push(fn)},
  });
  return {
    tab: port(a, b), hub: port(b, a),
    // The page is gone, so only the offscreen document is notified.
    close() { open = false; for (const fn of b.disconnect) enter('hub', fn)(); },
  };
}
