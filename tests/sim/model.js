// This model is independent of the sync protocol. Native controls fire 1 ms after an
// effective change. The host orders them by arrival time, not by the time of the
// click. Only a seek while paused determines an exact final position without a model
// of buffering, drift correction and playback start deadlines.
export function model(events, latency) {
  const arrivals = [];
  let back = 0;
  for (const e of events) {
    if (e.action === 'outage') back = Math.max(back, e.at + e.ms);
    else {
      const at = e.at + 1;
      arrivals.push({intent: e, at: e.side === 'guest' ? Math.max(at + latency, back) : at});
    }
  }
  let expected = 'paused', target;
  for (const {intent} of arrivals.sort((a, b) => a.at - b.at)) {
    if (intent.action === 'play') { expected = 'playing'; target = undefined; }
    if (intent.action === 'pause') expected = 'paused';
    if (intent.action === 'seek' && expected === 'paused') target = intent.to;
  }
  return {expected, target};
}
