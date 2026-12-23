import type { State } from './session.ts';

const modes: Record<string, string> = {
  starting: 'Waiting for your video · open the same episode and let any ad finish', calibrating: 'Waiting for the other player…', waiting: 'Waiting for host…',
  preparing: 'Loading your video…', scheduled: 'Starting…', playing: 'In sync · playing',
  paused: 'In sync · paused', stopped: 'Sync stopped',
};

// Returns a one-line description of a connected party for the pairing window and the
// video overlay. This function belongs to the content bundle. The popup receives the
// formatted text.
export function describe(status: State) {
  if (status.phase !== 'connected') return '';
  if ('away' in status && status.away) return 'Connection interrupted · reconnecting automatically…';
  if (status.lost) return 'Peacock video unavailable · dismiss the error in Peacock or reopen the episode';
  const ad = status.sync === 'stopped' ? '' : status.ad === 'held' ? 'An ad is paused on your side · press play in Peacock'
    : status.ad === 'local' ? 'Ad break on your side · sync resumes after it'
    : status.ad === 'peer' ? 'Waiting for their ad to finish…' : '';
  return [ad || (status.sync === 'preparing' && status.ready ? 'Waiting for their video to load…' : modes[status.sync]), status.syncError]
    .filter(Boolean).join(' · ');
}
