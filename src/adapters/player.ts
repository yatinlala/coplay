export interface VideoProbe {
  video(): HTMLVideoElement | null;
  signals(): Record<string, boolean>;
  clocks(): string[];
  play(): Promise<void>;
  pause(): void;
  seek(seconds: number): void;
}

export function htmlPlayer(
  video: VideoProbe['video'],
  signals: VideoProbe['signals'],
  clocks: VideoProbe['clocks'],
): VideoProbe {
  function current() {
    const element = video();
    if (!element) throw new Error('No video detected');
    return element;
  }
  return {
    video, signals, clocks,
    play: () => current().play(),
    pause: () => current().pause(),
    seek(seconds) { current().currentTime = seconds; },
  };
}
