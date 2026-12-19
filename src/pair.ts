import type { PairAction, PairStatus } from './content';

type Status = PairStatus | {phase: 'idle'};
const tab = Number(new URL(location.href).searchParams.get('tab'));
const el = (id: string) => document.getElementById(id)!;
const input = document.querySelector<HTMLTextAreaElement>('#input')!;
const code = document.querySelector<HTMLTextAreaElement>('#code')!;
const local = document.querySelector<HTMLInputElement>('#local')!;
const error = el('error');
const titles = {
  idle: 'Pair two browsers', gathering: 'Gathering addresses…',
  offer: 'Invitation ready', answer: 'Answer ready', connecting: 'Connecting…',
  connected: 'Direct P2P', closed: 'Pair again',
};
let phase: Status['phase'] | undefined;

function render(status: Status) {
  const next = status.phase;
  if (next !== phase) {
    phase = next;
    input.value = '';
    error.textContent = '';
    el('copy').textContent = 'Copy code';
    el('status').textContent = titles[next];
    el('start').hidden = el('options').hidden = next !== 'idle';
    el('outgoing').hidden = next !== 'offer' && next !== 'answer';
    el('incoming').hidden = next !== 'idle' && next !== 'offer';
    el('prompt').textContent = next === 'offer' ? 'Paste their answer' : 'Paste invitation';
    el('submit').textContent = next === 'offer' ? 'Connect' : 'Join';
    el('reset').hidden = next === 'idle';
    el('reset').textContent = next === 'connected' ? 'Disconnect' : next === 'closed' ? 'Start over' : 'Cancel';
    el('party').hidden = next !== 'connected';
    code.value = 'code' in status ? status.code : '';
  }
  if (status.phase === 'connected') {
    const ad = status.sync === 'stopped' ? '' : status.ad === 'held' ? 'An ad is paused on your side · press play in Peacock'
      : status.ad === 'local' ? 'Ad break on your side · sync resumes after it'
      : status.ad === 'peer' ? 'Waiting for their ad to finish…' : '';
    el('sync').textContent = status.lost ? 'Your video is gone · dismiss the error in Peacock or open the episode again'
      : [ad || (status.sync === 'preparing' && status.ready ? 'Waiting for their video to load…' : modes[status.sync]), status.syncError].filter(Boolean).join(' · ');
  }
  el('detail').textContent = status.phase === 'connected'
    ? `${status.path} · RTT ${status.rtt ?? '…'} ms` : status.phase === 'closed'
    ? status.error : next === 'answer' ? 'Waiting for your friend to connect…' : '';
}

const modes: Record<string, string> = {
  starting: 'Waiting for your video · open the same one, outside of ads', calibrating: 'Waiting for the other player…', waiting: 'Waiting for host…',
  preparing: 'Loading your video…', scheduled: 'Starting…', playing: 'In sync · playing',
  paused: 'In sync · paused', stopped: 'Sync stopped',
};

let revision = 0;
let pending = false;
async function send(request: PairAction) {
  if (pending && request.action === 'inspect') return;
  const id = ++revision;
  pending = true;
  try {
    const result = await chrome.tabs.sendMessage(tab, request);
    if (id !== revision) return;
    if (result.failure) error.textContent = result.failure;
    else render(result);
  } catch (reason) {
    clearInterval(timer);
    render({phase: 'idle'});
    el('start').hidden = el('options').hidden = el('incoming').hidden = true;
    el('status').textContent = 'Player tab unavailable';
    error.textContent = `Reopen pairing from Peacock. ${(reason as Error).message}`;
  } finally {
    if (id === revision) pending = false;
  }
}

el('create').onclick = () => send({action: 'create', text: '', localOnly: local.checked});
el('submit').onclick = () => send(phase === 'offer' ? {action: 'accept', text: input.value}
  : {action: 'join', text: input.value, localOnly: local.checked});
el('reset').onclick = () => send({action: 'disconnect'});
el('resync').onclick = () => send({action: 'sync'});
el('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(code.value);
    el('copy').textContent = 'Copied';
  } catch (reason) {
    error.textContent = `Copy manually. ${(reason as Error).message}`;
    code.select();
  }
};
const timer = setInterval(() => send({action: 'inspect'}), 500);
void send({action: 'inspect'});
