// Runs in a parent page in the browser. Each side has a frame with the unmodified
// content script and its own Peacock DOM, and a frame with the script that owns the connection.
// Both use the clock origin of that side. Only the
// parent has access to both true positions. One browser task completes all promise
// continuations.
export async function run(input) {
  const {port1, port2} = new MessageChannel();
  const turn = () => new Promise(done => { port1.onmessage = done; port2.postMessage(null); });
  const clock = scheduler(1000, turn);
  const time = () => clock.now() - 1000;
  let back = 0;
  const net = network(clock, () => Math.max(input.latency, back - time()));
  const sides = [], history = [], retired = [], intents = [];
  function side(name, options, skew) {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const w = frame.contentWindow;
    w.Date.now = () => 1800000000000 + time();
    const connection = document.createElement('iframe');
    document.body.append(connection);
    const hub = connection.contentWindow;
    hub.Date.now = w.Date.now;
    hub.RTCPeerConnection = net.Connection;
    let receive, port, toHub;
    hub.eval(`(${fixture})`)(clock, skew);
    // Replaces offscreen.js. Real window messages would run outside the virtual clock.
    const parent = {postMessage(data) { if (data.kind === 'message') port.postMessage(data.message); }};
    const toFrame = data => toHub({source: parent, data});
    hub.eval(`(function (window, location) {${script}\n})`)({parent, addEventListener: (_, fn) => { toHub = fn; },
      setTimeout: hub.setTimeout, setInterval: hub.setInterval}, {search: '?version=' + manifest.version});
    w.chrome.runtime = {
      getManifest: () => manifest, onMessage: {addListener: fn => { receive = fn; }}, sendMessage: async () => true,
      connect() {
        const link = channel();
        port = link.hub;
        toFrame({kind: 'connect', port: 1, tab: 1});
        port.onMessage.addListener(message => toFrame({kind: 'message', port: 1, message}));
        return link.tab;
      },
    };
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
      for (let i = 0; state.phase === 'gathering'; i++) {
        if (i === 10000) throw Error('L7: pairing stalled before clock start');
        await turn();
        state = await send('inspect');
      }
      if (state.phase !== expected) throw Error(state.error || state.phase);
      return state.code;
    }
    sides.push({name, frame, connection, sim, send, code, inserted: options.inserted});
  }
  const fail = failure => ({failure, time: time(), intents, history: history.slice(-8), calls: sides.map(s => s.sim.log.slice(-6))});
  try {
    side('host', input.players[0], 0);
    side('guest', input.players[1], input.skew);
    const [host, guest] = sides;
    const baseline = clock.pending();
    const offer = await host.code('create', 'offer');
    await host.send('accept', await guest.code('join', 'answer', offer));
    for (const e of input.events) clock.timer(() => {
      if (e.action === 'outage') { intents.push(e); back = Math.max(back, time() + e.ms); return; }
      const side = sides.find(s => s.name === e.side);
      const {sim, frame} = side;
      switch (e.action) {
        case 'replace': {
          retired.push({sim, calls: sim.log.length});
          sim.dispose();
          side.sim = frame.contentWindow.createSim({at: Math.max(0, sim.content() + (e.by ?? 0)), playing: true, inserted: side.inserted, breaks: e.breaks ?? []});
          break;
        }
        case 'buffer': sim.buffer(e.ms); break;
        // Peacock removes the scrubber during an ad.
        case 'seek': if (sim.slider().isConnected) { intents.push(e); sim.user.pick(e.to); } break;
        case 'jump': if (sim.slider().isConnected) { intents.push(e); sim.user.jump(e.by); } break;
        case 'play': case 'pause':
          if (sim.paused === (e.action === 'play')) intents.push(e);
          sim.user[e.action]();
          break;
        default: throw Error('Unknown action ' + e.action);
      }
    }, e.at);
    const natural = !input.assist && input.events.some(e => e.action === 'play') && input.players.some(p => p.breaks?.length);
    const quiet = Math.max(0, ...input.events.map(e => e.at + (e.ms ?? 0)));
    // Allow for the time to play every break and the content between them.
    const breaks = input.assist ? [...input.players, ...input.events].flatMap(p => p.breaks ?? []) : [];
    const ads = breaks.reduce((sum, b) => sum + b.length * 1000 + 5000, 0) + Math.max(0, ...breaks.map(b => b.at * 1000));
    let stable = 0, previous;
    while (time() < quiet + 60000 + ads) {
      await clock.advance(250);
      if (input.assist && time() > quiet) for (const side of sides) {
        side.held = side.sim.inAd() && side.sim.paused ? (side.held ?? 0) + 250 : 0;
        if (side.held < 3000) continue;
        side.held = 0;
        intents.push({at: time(), side: side.name, action: 'play'});
        side.sim.user.play();
      }
      const states = await Promise.all(sides.map(s => s.send('inspect')));
      const positions = sides.map(s => s.sim.content());
      history.push([time(), ...states.map(s => s.sync), ...positions]);
      if (retired.some(old => old.sim.log.length !== old.calls)) return fail('S8:retired player');
      for (const {name, sim} of sides) {
        if (sim.violations.length) return fail(`S1:${name}:${sim.violations[0].split(' ')[0]}`);
        if (sim.silent()) return fail(`S1:${name}:ad replay`);
      }
      const ok = sides.every(({sim}, i) => !sim.inAd() && !sim.seeking() && states[i].phase === 'connected'
        && !states[i].away && states[i].sync === (sim.paused ? 'paused' : 'playing')
        && Math.abs(states[i].position - positions[i]) < .25);
      const mode = states[0].sync;
      const aligned = ok && mode === states[1].sync && Math.abs(positions[0] - positions[1]) < .25;
      const advancing = !previous || positions.every((pos,i) =>
        Math.abs(pos - previous[i] - (mode === 'playing' ? .25 : 0)) < .05);
      previous = positions;
      // With several breaks, continue until no break remains ahead of either player.
      const finished = input.assist ? mode === 'paused' || sides.every(s => s.sim.breaks.every(b => b.watched || b.at < s.sim.content()))
        : !natural || sides.every(s => s.sim.breaks.every(b => b.watched));
      stable = time() > quiet && finished && aligned && advancing ? stable + 250 : 0;
      if (stable >= 5000) break;
    }
    if (natural && sides.some(s => s.sim.breaks.some(b => !b.watched))) return fail('L3:missed break');
    if (stable < 5000) return fail('L1:convergence');

    const {expected, target} = input.ordered ? model(intents, input.latency) : input.assist ? {expected: model(intents, input.latency).expected} : input;
    if (natural && history.at(-1)[1] !== 'playing') return fail('L3:resume');
    if (expected && history.at(-1)[1] !== expected) return fail('L2:mode');
    if (target !== undefined && sides.some(s => Math.abs(s.sim.content() - target) >= .25)) return fail('L2:seek');
    for (const s of sides) await s.send('disconnect');
    // Teardown includes a final pause. No other command may follow it.
    const counts = sides.map(s => s.sim.log.length);
    await clock.advance(3000);
    if (sides.some((s,i) => s.sim.log.length !== counts[i])) return fail('S8:late control');
    // The timers that publish late ad lengths were pending at the start.
    const published = input.players.filter(p => p.lengthsAfter <= time()).length;
    if (clock.pending() !== baseline - published) return fail('L8:timer leak');
    return {history, calls: sides.map(s => s.sim.log)};
  } finally {
    port1.close(); port2.close();
    for (const s of sides) { s.frame.remove(); s.connection.remove(); }
  }
}
