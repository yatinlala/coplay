import type { PairAction, PairStatus } from '../extension/session';
import { download } from './download';

type Status = PairStatus | {phase: 'idle'};
const params = new URL(location.href).searchParams;
const tab = Number(params.get('tab'));
let joining = params.get('mode') === 'join';
const el = (id: string) => document.getElementById(id)!;
const input = document.querySelector<HTMLTextAreaElement>('#input')!;
const code = document.querySelector<HTMLTextAreaElement>('#code')!;
const local = document.querySelector<HTMLInputElement>('#local')!;
const relay = document.querySelector<HTMLInputElement>('#relay')!;
const server = document.querySelector<HTMLInputElement>('#server')!;
const remember = document.querySelector<HTMLInputElement>('#remember')!;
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
    el('save').hidden = false;
    input.value = '';
    error.textContent = '';
    el('copy').textContent = 'Copy code';
    el('status').textContent = titles[next];
    el('start').hidden = next !== 'idle' || joining;
    el('switch').hidden = el('options').hidden = next !== 'idle';
    el('switch').textContent = joining ? 'Create a party instead' : 'Join a party instead';
    el('privacy').hidden = next !== 'idle';
    el('send').textContent = next === 'offer' ? 'Send this invitation privately to your friend' : 'Send this answer privately to your friend';
    el('outgoing').hidden = next !== 'offer' && next !== 'answer';
    el('incoming').hidden = !(next === 'idle' && joining) && next !== 'offer';
    el('prompt').textContent = next === 'offer' ? 'Paste their answer' : 'Paste invitation';
    el('submit').textContent = next === 'offer' ? 'Connect' : 'Join';
    el('reset').hidden = next === 'idle';
    el('reset').textContent = next === 'connected' ? 'Disconnect' : next === 'closed' ? 'Start over' : 'Cancel';
    el('party').hidden = next !== 'connected';
    code.value = 'code' in status ? status.code : '';
  }
  if (status.phase === 'connected') {
    el('sync').textContent = status.text;
    el('status').textContent = status.away ? 'Reconnecting…' : status.relayed ? 'TURN relay' : titles.connected;
  }
  el('detail').textContent = status.phase === 'connected'
    ? `${status.path} · RTT ${status.rtt ?? '…'} ms` : status.phase === 'closed'
    ? status.error : next === 'answer' ? 'Waiting for your friend to connect…' : '';
}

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
    // The page may be reloading. Keep polling, and render every control when it returns.
    render({phase: 'idle'});
    phase = undefined;
    el('start').hidden = el('options').hidden = el('incoming').hidden = el('save').hidden = el('switch').hidden = el('privacy').hidden = true;
    el('status').textContent = 'Player tab unavailable';
    error.textContent = `Wait for Peacock to load, or reopen pairing from Peacock. ${(reason as Error).message}`;
  } finally {
    if (id === revision) pending = false;
  }
}

// Extension page storage is separate from Peacock's storage. Never save credentials
// automatically or copy them into the invitation, the report or a visible input.
function options() {
  relay.disabled = local.checked;
  el('settings').hidden = local.checked || !relay.checked;
  el('forget').hidden = !localStorage.turn;
  server.placeholder = localStorage.turn ? 'Saved server · paste to replace' : 'Paste TURN credentials as JSON';
}
local.onchange = relay.onchange = options;
relay.checked = remember.checked = !!localStorage.turn;
el('forget').onclick = () => {
  localStorage.removeItem('turn');
  server.value = '';
  relay.checked = remember.checked = false;
  options();
};
options();

function start(action: 'create' | 'join') {
  const request = {action, text: input.value, localOnly: local.checked};
  if (local.checked || !relay.checked) return send(request);
  const raw = server.value.trim() || localStorage.turn;
  if (!raw) return send({...request, relay: {}});
  let config: RTCIceServer;
  try {
    const {urls, username, credential} = JSON.parse(raw);
    const list = Array.isArray(urls) ? urls : [urls];
    if (!list.length || list.length > 8 || !list.every(url => typeof url === 'string' &&
        /^turns?:(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d{1,5})?(?:\?transport=(?:udp|tcp))?$/i.test(url)) ||
        typeof username !== 'string' || !username || typeof credential !== 'string' || !credential) throw Error();
    config = {urls, username, credential};
  } catch {
    error.textContent = 'Paste a TURN JSON object with urls, username and credential. Never paste a provider API key.';
    return;
  }
  if (remember.checked) localStorage.turn = JSON.stringify(config);
  else localStorage.removeItem('turn');
  server.value = '';
  options();
  return send({...request, relay: {server: config}});
}

el('create').onclick = () => start('create');
el('submit').onclick = () => phase === 'offer' ? send({action: 'accept', text: input.value}) : start('join');
el('reset').onclick = () => send({action: 'disconnect'});
el('resync').onclick = () => send({action: 'sync'});
el('switch').onclick = () => {
  joining = !joining;
  phase = undefined;
  render({phase: 'idle'});
};
el('save').onclick = async () => {
  try {
    const result = await chrome.tabs.sendMessage(tab, {action: 'report'});
    if (result.failure) throw new Error(result.failure);
    download(`coplay-report-${result.saved.slice(0, 19).replaceAll(':', '.')}.json`, result);
  } catch (reason) {
    error.textContent = `Could not save report. ${(reason as Error).message}`;
  }
};
el('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(code.value);
    el('copy').textContent = 'Copied';
  } catch (reason) {
    error.textContent = `Copy manually. ${(reason as Error).message}`;
    code.select();
  }
};
setInterval(() => send({action: 'inspect'}), 500);
void send({action: 'inspect'});
