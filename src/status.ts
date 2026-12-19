import type { State } from './content';

const modes: Record<string, string> = {
  starting: 'Waiting for your video · open the same one, outside of ads', calibrating: 'Waiting for the other player…', waiting: 'Waiting for host…',
  preparing: 'Loading your video…', scheduled: 'Starting…', playing: 'In sync · playing',
  paused: 'In sync · paused', stopped: 'Sync stopped',
};

// One line on what is going on while paired, for the pairing window and the video.
// Only content.ts may import this: shared code would be split into a file that
// Chrome doesn't load for content scripts.
export function describe(status: State) {
  if (status.phase !== 'connected') return '';
  if ('away' in status && status.away) return 'Connection interrupted · reconnecting by itself…';
  if (status.lost) return 'Your video is gone · dismiss the error in Peacock or open the episode again';
  const ad = status.sync === 'stopped' ? '' : status.ad === 'held' ? 'An ad is paused on your side · press play in Peacock'
    : status.ad === 'local' ? 'Ad break on your side · sync resumes after it'
    : status.ad === 'peer' ? 'Waiting for their ad to finish…' : '';
  return [ad || (status.sync === 'preparing' && status.ready ? 'Waiting for their video to load…' : modes[status.sync]), status.syncError]
    .filter(Boolean).join(' · ');
}
