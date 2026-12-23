// Timers with equal deadlines run in insertion order. The wiring tests also require
// intervals and a full event loop turn for Web APIs between ticks.
export function scheduler(start = 0, flush = async () => {}) {
  const queue = new Set();
  let now = start;
  function timer(fn, ms = 0, every = 0) {
    const task = {fn, at: now + Math.max(0, ms), every};
    queue.add(task);
    return task;
  }
  const cancel = task => queue.delete(task);
  function after(ms, fn) {
    const task = timer(fn, ms);
    return () => cancel(task);
  }
  async function advance(ms) {
    if (!Number.isFinite(ms) || ms < 0) throw new Error('Invalid advance');
    const end = now + ms;
    for (let budget = 1e6; ; budget--) {
      let next;
      for (const t of queue) if (t.at <= end && (!next || t.at < next.at)) next = t;
      if (!next) break;
      if (!budget) throw new Error('Event loop did not settle');
      now = next.at;
      if (next.every) next.at += next.every;
      else cancel(next);
      next.fn();
      await flush();
    }
    now = end;
  }
  return {now: () => now, after, advance, timer, cancel, pending: () => queue.size, tasks: () => [...queue],
    clear: (keep = []) => { for (const t of queue) if (!keep.includes(t)) queue.delete(t); }};
}
