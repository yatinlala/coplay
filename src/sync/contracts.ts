// Clock values and delays are in milliseconds. Content positions are in seconds.
export interface Clock {
  now(): number;
  after(ms: number, callback: () => void): () => void;
}

export type Intent = { action: 'play' | 'pause' } | { action: 'seek'; position: number };
export interface Player {
  read(): {
    contentId: string;
    phase: 'content' | 'ad' | 'unknown';
    position: number; // during an ad, the position at which content will resume
    seekLimit?: number; // last reachable content second if the duration is rounded
    playing: boolean;
    ready: boolean; // false while seeking or buffering
  };
  // Reports only controls used by the local user, never effects of the methods
  // below. Play and pause may be reported during an ad. If a seek with an unknown target
  // stops at an ad, the start of the break is reported immediately and the target after
  // the ad. None of the methods below may be called during an ad.
  onIntent(listener: (intent: Intent) => void): () => void;
  pause(): void;
  seek(position: number): void;
  // Corrects a small error by changing the speed until the position has shifted by
  // this many seconds. Replaces an unfinished adjustment. A pause, seek or ad
  // cancels it.
  adjust(seconds: number): void;
  // Seeks and leaves the player paused at the target. An ad before the target plays without
  // user input, because waiting in an ad only delays the party. After such an ad, the caller
  // pauses the player. If `running` is false, this applies only to breaks that the player knows.
  cue(position: number, running: boolean): void;
  play(): Promise<void>;
}

// An authenticated, reliable and ordered channel for one session.
export interface Transport {
  session: string;
  send(text: string): void;
  subscribe(receive: (text: string) => void, disconnected: () => void): () => void;
}
