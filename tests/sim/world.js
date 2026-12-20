// Runs in a browser parent page. Each frame gets the unmodified production
// bundle, its own Peacock DOM and a different clock origin. Only the parent
// knows both true positions. One browser task drains all promise continuations.
export async function run(input) {
  const {port1, port2} = new MessageChannel();
  const turn = () => new Promise(done => { port1.onmessage = done; port2.postMessage(null); });
  const clock = scheduler(1000, turn);
  const time = () => clock.now() - 1000;
  let back = 0;
  const net = network(clock, () => Math.max(input.latency, back - time()));
  const sides = [], history = [];
  function side(name, options, skew) {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const w = frame.contentWindow;
    w.Date.now = () => 1800000000000 + time();
    w.RTCPeerConnection = net.Connection;
    let receive;
    w.chrome.runtime = {getManifest: () => manifest, onMessage: {addListener: fn => { receive = fn; }}};
    w.eval(`(${fixture})`)(clock, skew);
    const sim = w.createSim(options);
    w.eval(bundle);
    async function send(action, text = '') {
      const result = await new Promise(reply => receive({action, text, localOnly: true}, {}, reply));
      if (result.failure) throw Error(result.failure);
      return result;
    }
    async function code(action, expected, text) {
      let state = await send(action, text);
      while (state.phase === 'gathering') { await turn(); state = await send('inspect'); }
      if (state.phase !== expected) throw Error(state.error || state.phase);
      return state.code;
    }
    sides.push({name, frame, sim, send, code});
  }
  const fail = failure => ({failure, time: time(), history: history.slice(-8), calls: sides.map(s => s.sim.log.slice(-6))});
  try {
    side('host', input.players[0], 0);
    side('guest', input.players[1], input.skew);
    const [host, guest] = sides;
    const baseline = clock.pending();
    const offer = await host.code('create', 'offer');
    await host.send('accept', await guest.code('join', 'answer', offer));
    for (const e of input.events) clock.timer(() => {
      if (e.action === 'outage') { back = Math.max(back, time() + e.ms); return; }
      const {sim} = sides.find(s => s.name === e.side);
      if (e.action === 'seek') sim.user.pick(e.to);
      else sim.user[e.action]();
    }, e.at);
    const quiet = Math.max(input.players.some(p => p.breaks?.length) ? 15000 : 0, ...input.events.map(e => e.at + (e.ms ?? 0)));
    let stable = 0, previous;
    while (time() < quiet + 60000) {
      await clock.advance(250);
      const states = await Promise.all(sides.map(s => s.send('inspect')));
      const positions = sides.map(s => s.sim.content());
      history.push([time(), ...states.map(s => s.sync), ...positions]);
      for (const {name, sim} of sides) if (sim.violations.length) return fail(`S1:${name}:${sim.violations[0].split(' ')[0]}`);
      const ok = sides.every(({sim}, i) => !sim.inAd() && !sim.seeking() && states[i].phase === 'connected'
        && !states[i].away && states[i].sync === (sim.paused ? 'paused' : 'playing')
        && Math.abs(states[i].position - positions[i]) < .25);
      const mode = states[0].sync;
      const aligned = ok && mode === states[1].sync && Math.abs(positions[0] - positions[1]) < .25;
      const advancing = !previous || positions.every((pos,i) =>
        Math.abs(pos - previous[i] - (mode === 'playing' ? .25 : 0)) < .05);
      previous = positions;
      stable = time() > quiet && aligned && advancing ? stable + 250 : 0;
      if (stable >= 5000) break;
    }
    if (stable < 5000) return fail('L1:convergence');
    const natural = input.events.some(e => e.action === 'play') && input.players.some(p => p.breaks?.length);
    if (natural && sides.some(s => s.sim.breaks.some(b => !b.watched))) return fail('L3:missed break');
    if (input.expected && history.at(-1)[1] !== input.expected) return fail('L2:mode');
    if (input.target !== undefined && sides.some(s => Math.abs(s.sim.content() - input.target) >= .25)) return fail('L2:seek');
    for (const s of sides) await s.send('disconnect');
    // A final pause belongs to teardown. Nothing may run afterwards.
    const counts = sides.map(s => s.sim.log.length);
    await clock.advance(3000);
    if (sides.some((s,i) => s.sim.log.length !== counts[i])) return fail('S8:late control');
    if (clock.pending() !== baseline) return fail('L8:timer leak');
    return {history, calls: sides.map(s => s.sim.log)};
  } finally {
    port1.close(); port2.close();
    for (const s of sides) s.frame.remove();
  }
}
