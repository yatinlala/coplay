const prefix = 'COPLAY1:';
const maxBytes = 32768;
export const lifetime = 10 * 60_000;

export interface Bundle {
  session: string;
  secret: string;
  created: number;
  version: string;
  type: 'offer' | 'answer';
  sdp: string;
}

export async function encode(bundle: Bundle) {
  const json = JSON.stringify(bundle);
  if (new TextEncoder().encode(json).length > maxBytes) throw new Error('Description too large');
  const compressed = new Blob([json]).stream().pipeThrough(new CompressionStream('deflate'));
  const bytes = new Uint8Array(await new Response(compressed).arrayBuffer());
  return prefix + btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function unpack(text: string) {
  const bytes = Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const output = new Uint8Array(maxBytes);
  let length = 0;
  while (true) {
    const {value, done} = await reader.read();
    if (done) break;
    if (length + value.length > maxBytes) {
      await reader.cancel();
      throw new Error('Oversized description');
    }
    output.set(value, length);
    length += value.length;
  }
  return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(output.subarray(0, length)));
}

export async function decode(text: string, type: Bundle['type'], allowRelay = false): Promise<Bundle> {
  if (typeof text !== 'string' || text.length > 48000) throw new Error('Invalid pairing code size');
  text = text.trim();
  if (!text.startsWith(prefix)) throw new Error('Expected a COPLAY1 pairing code');
  let data;
  try {
    data = await unpack(text.slice(prefix.length));
  } catch {
    throw new Error('Damaged or incomplete pairing code. Copy the entire code again.');
  }
  const own = chrome.runtime.getManifest().version;
  if (data?.version !== own) {
    const theirs = typeof data?.version === 'string' && /^[\d.]{1,20}$/.test(data.version) ? data.version : 'an older version';
    throw new Error(`You are using Coplay ${own}, but the other person is using ${theirs}. Install the same version on both and reload Peacock.`);
  }
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  if (!data || typeof data.session !== 'string' || !uuid.test(data.session) ||
      typeof data.secret !== 'string' || !uuid.test(data.secret) || !Number.isSafeInteger(data.created) ||
      typeof data.sdp !== 'string' || !data.sdp.startsWith('v=0\r\n') ||
      !/^m=application /m.test(data.sdp) || /^m=(?!application )/m.test(data.sdp)) throw new Error('Invalid connection description');
  if (!allowRelay && /\btyp\s+relay\b/i.test(data.sdp)) {
    throw new Error('Invalid direct pairing: this code includes TURN. Both people must allow relay or start over without it.');
  }
  if (data.type !== type) throw new Error(`Expected an ${type} code`);
  const age = Date.now() - data.created;
  if (age > lifetime || age < -lifetime) throw new Error('Code expired or device clocks disagree. Start again.');
  return data;
}
