import type { Action, Status } from './content';

const button = (id: string) => document.querySelector<HTMLButtonElement>(`#${id}`)!;
const state = document.querySelector('pre')!;
const error = document.querySelector('#error')!;
const count = document.querySelector('#count')!;
let recording = false;

function render(status: Status) {
  recording = status.recording;
  const { video, signals, clocks } = status.state;
  state.textContent = [
    video ? `${video.paused ? 'Paused' : 'Playing'}  ${video.position.toFixed(2)} / ${video.duration?.toFixed(2) ?? '?'} s` : 'No video detected',
    ...(video ? [`Ready ${video.readyState}  Seeking ${video.seeking}`] : []),
    `UI clocks: ${clocks.join(' · ') || 'not found'}`,
    ...Object.entries(signals).map(([key, value]) => `${key}: ${value ? 'visible' : 'hidden'}`),
  ].join('\n');
  for (const id of ['play', 'pause', 'seek']) button(id).disabled = !video || signals.countdown;
  button('record').disabled = false;
  button('record').textContent = recording ? 'Stop recording' : 'Start recording';
  button('export').disabled = !status.count;
  count.textContent = `${recording ? 'Recording' : 'Idle'} · ${status.count} events in this tab`;
}

async function init() {
  const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
  async function send(action: Action) {
    const result = await chrome.tabs.sendMessage(tab.id!, action);
    if (result.failure) throw new Error(result.failure);
    if (action === 'export') {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([JSON.stringify(result.trace)], {type:'application/json'}));
      link.download = 'finger-trace.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } else render(result);
  }
  function fail(reason: Error) {
    state.textContent = 'Open or reload a Peacock tab.';
    error.textContent = reason.message;
    for (const control of document.querySelectorAll('button')) control.disabled = true;
  }
  try { await send('status'); } catch (reason) { fail(reason as Error); return; }
  button('pair').onclick = () => {
    // A tab would hide Peacock, and Chrome slows timers in hidden tabs.
    void chrome.windows.create({
      url: chrome.runtime.getURL('pair.html?tab=' + tab.id), type: 'popup', width: 560, height: 680,
    });
  };
  for (const id of ['play', 'pause', 'seek', 'record', 'export'] as const) {
    button(id).onclick = () => {
      error.textContent = '';
      send(id === 'record' ? (recording ? 'stop' : 'start') : id)
        .catch(reason => { error.textContent = reason.message; });
    };
  }
  const timer = setInterval(() => send('status').catch(reason => {
    clearInterval(timer);
    fail(reason);
  }), 500);
}
void init();
