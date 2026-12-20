import type { Action, Status } from '../extension/content';
import type { PairAction, PairStatus } from '../extension/session';
import { download } from './download';

const el = (id: string) => document.getElementById(id)!;
const diagnostics = document.querySelector('details')!;
const error = el('error');
let recording = false;

function render(status: PairStatus) {
  const connected = status.phase === 'connected';
  const idle = status.phase === 'idle';
  const closed = status.phase === 'closed';
  el('start').hidden = !idle;
  el('connected').hidden = !connected;
  el('details').hidden = status.phase === 'idle';
  el('details').className = connected ? 'link' : '';
  el('details').textContent = connected ? 'Party details & report' : closed ? 'Pair again or save report' : 'Continue pairing';
  el('service').classList.toggle('active', !status.lost);
  el('service').textContent = status.lost ? 'No video' : 'Peacock';
  el('title').textContent = connected ? status.text : idle ? 'Watch together' : closed ? 'Disconnected' : 'Pairing in progress';
  el('description').textContent = connected ? `${status.relayed ? 'TURN relay' : 'Direct connection'} · ${status.rtt ?? '…'} ms round trip`
    : status.phase === 'closed' ? status.error
    : idle ? 'Open the same episode on Peacock, then pair with a friend.'
    : 'Finish exchanging codes in the pairing window.';
  diagnostics.hidden = false;
}

function renderProbe(status: Status) {
  recording = status.recording;
  const {video, signals, clocks} = status.state;
  el('state').textContent = [
    video ? `${video.paused ? 'Paused' : 'Playing'}  ${video.position.toFixed(2)} / ${video.duration?.toFixed(2) ?? '?'} s` : 'No video detected',
    ...(video ? [`Ready ${video.readyState}  Seeking ${video.seeking}`] : []),
    `UI clocks: ${clocks.join(' · ') || 'not found'}`,
    ...Object.entries(signals).map(([key, value]) => `${key}: ${value ? 'visible' : 'hidden'}`),
  ].join('\n');
  el('record').textContent = recording ? 'Stop recording' : 'Start recording';
  document.querySelector<HTMLButtonElement>('#export')!.disabled = !status.count;
  el('count').textContent = `${recording ? 'Recording' : 'Idle'} · ${status.count} events in this tab`;
}

async function init() {
  const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
  async function send(request: Action | PairAction) {
    const reply = await chrome.tabs.sendMessage(tab.id!, request);
    if (reply.failure) throw new Error(reply.failure);
    if (request === 'export') download('coplay-trace.json', reply.trace);
    else if (typeof request === 'string') renderProbe(reply);
    else render(reply);
  }
  const open = (mode: string) => chrome.windows.create({
    url: chrome.runtime.getURL(`pair.html?tab=${tab.id}&mode=${mode}`),
    type: 'popup', width: 520, height: 670,
  });
  el('pair').onclick = () => open('create');
  el('join').onclick = () => open('join');
  el('details').onclick = () => open('status');
  el('resync').onclick = () => send({action: 'sync'}).catch(fail);
  el('disconnect').onclick = () => send({action: 'disconnect'}).catch(fail);
  diagnostics.ontoggle = () => { if (diagnostics.open) void send('status').catch(fail); };
  el('record').onclick = () => send(recording ? 'stop' : 'start').catch(fail);
  el('export').onclick = () => send('export').catch(fail);

  function fail(reason: Error) {
    clearInterval(timer);
    el('description').textContent = 'Open or reload a Peacock tab.';
    error.textContent = reason.message;
    for (const control of document.querySelectorAll('button')) control.disabled = true;
  }
  async function refresh() {
    await send({action: 'inspect'});
    if (diagnostics.open) await send('status');
  }
  const timer = setInterval(() => refresh().catch(fail), 500);
  await refresh().catch(fail);
}
void init();
