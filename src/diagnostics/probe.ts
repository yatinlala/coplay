interface VideoProbe {
  video(): HTMLVideoElement | null;
  signals(): Record<string, boolean>;
  clocks(): string[];
}

const events = ['loadedmetadata', 'durationchange', 'play', 'playing', 'pause',
  'seeking', 'seeked', 'waiting', 'canplay', 'ended', 'emptied', 'error'];

export function diagnostics(player: VideoProbe) {
  let video: HTMLVideoElement | null = null;
  let generation = 0;
  let start = 0;
  let timer: number | undefined;
  const trace: { ms: number; event: string; state: ReturnType<typeof snapshot> }[] = [];

  function snapshot(video: HTMLVideoElement | null) {
    return {
      signals: player.signals(),
      clocks: player.clocks(),
      video: video && {
        generation, position: video.currentTime, duration: video.duration,
        paused: video.paused, seeking: video.seeking, readyState: video.readyState,
        errorCode: video.error?.code ?? null,
      },
    };
  }

  function record(event: string) {
    trace.push({ ms: Math.round(performance.now() - start), event, state: snapshot(video) });
    if (trace.length > 2400) trace.shift();
  }

  function onEvent(event: Event) { record(event.type); }

  function bind(next: HTMLVideoElement | null) {
    if (video === next) return;
    for (const event of events) video?.removeEventListener(event, onEvent);
    video = next;
    if (next) generation++;
    for (const event of events) video?.addEventListener(event, onEvent);
  }

  function sample() {
    const next = player.video();
    const changed = next !== video;
    bind(next);
    record(changed ? 'video-change' : 'sample');
  }

  return {
    start() {
      if (timer !== undefined) return;
      trace.length = 0;
      generation = 0;
      start = performance.now();
      sample();
      timer = window.setInterval(sample, 250);
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
      bind(null);
    },
    status() {
      const recording = timer !== undefined;
      const state = snapshot(recording ? video : player.video());
      return { recording, count: trace.length, state };
    },
    trace,
  };
}
