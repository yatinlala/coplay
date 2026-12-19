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
    position: number;
    playing: boolean;
    ready: boolean; // false during seeking or buffering
  };
  // Only genuine local controls, never effects of the methods below.
  onIntent(listener: (intent: Intent) => void): () => void;
  pause(): void;
  seek(position: number): void;
  play(): Promise<void>;
}

// One already authenticated, reliable, ordered channel per session.
export interface Transport {
  session: string;
  send(text: string): void;
  subscribe(receive: (text: string) => void, disconnected: () => void): () => void;
}
