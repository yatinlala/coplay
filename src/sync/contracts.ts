// Clock values and delays are milliseconds. Content positions are seconds.
export interface Clock {
  now(): number;
  after(ms: number, callback: () => void): () => void;
}

export type Intent = { action: 'play' | 'pause' } | { action: 'seek'; position: number };
export interface Player {
  read(): {
    contentId: string;
    phase: 'content' | 'ad' | 'unknown';
    position: number; // during an ad, where the content left off or will land
    seekLimit?: number; // last addressable content second when duration is rounded
    playing: boolean;
    ready: boolean; // false during seeking or buffering
  };
  // Only genuine local controls, never effects of the methods below. Play and
  // pause may arrive during an ad. None of the methods may be called in one.
  onIntent(listener: (intent: Intent) => void): () => void;
  pause(): void;
  seek(position: number): void;
  // Gain or lose this many seconds by briefly changing speed, for small errors.
  // Replaces an unfinished adjustment; any pause, seek or ad cancels it.
  adjust(seconds: number): void;
  // Seek and end up paused. If `running`, an ad in the way plays by itself.
  cue(position: number, running: boolean): void;
  play(): Promise<void>;
}

// One already authenticated, reliable, ordered channel per session.
export interface Transport {
  session: string;
  send(text: string): void;
  subscribe(receive: (text: string) => void, disconnected: () => void): () => void;
}
