// Controls live Peacock tests in a Windows virtual machine. Run it without arguments
// for usage. It requires libvirt and SSH, but no open virtual machine window.
import { execFile, spawn } from 'node:child_process';
import { chmod, copyFile, mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import net from 'node:net';
import { join, resolve } from 'node:path';
import { promisify, parseArgs } from 'node:util';

const run = promisify(execFile);
const here = import.meta.dirname;
const folder = resolve(here, '../../.local/live-vm');
const file = name => join(folder, name);
const sock = join(here, 'sock');
const port = 19223;
// Marks a virtual machine that "up" started. libvirt discards the mark when Windows shuts
// down. A domain ID is not sufficient: IDs start at 1 again when libvirtd restarts, and
// libvirtd exits after two minutes without a running virtual machine.
const started = 'https://coplay.invalid/started';
const usage = `Usage: npm run live -- COMMAND

  setup --share DIR --domain NAME [--host ADDRESS]
                                     prepare the script to run once in Windows
  up                                 start Windows if necessary and connect to Chrome
  status                             display the state of each part
  run                                run JavaScript from stdin, see daemon.mjs
  probe SECONDS [NAME]               record player and ad signals without controlling playback
  down [--keep | --shutdown]         close the test browser and disconnect

DIR is a folder on this computer that is shared with the virtual machine. NAME is the name of
the virtual machine in libvirt. ADDRESS is the address of this computer on its network, which
is determined automatically for a libvirt network.
"down" shuts Windows down only if "up" started it. --keep leaves it running and
--shutdown always shuts it down.`;

const wait = ms => new Promise(done => setTimeout(done, ms));
const json = async name => JSON.parse(await readFile(file(name), 'utf8'));
async function config() {
  if (!existsSync(file('config.json'))) throw new Error('Run "npm run live -- setup --share DIR" first');
  return json('config.json');
}
async function until(what, seconds, check) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(1000)) {
    const value = await check();
    if (value) return value;
  }
  throw new Error(`Timed out waiting for ${what}`);
}

// virsh translates its output, for example the state "shut off".
const virsh = async (...args) => (await run('virsh', ['-c', 'qemu:///system', ...args], {env: {...process.env, LC_ALL: 'C'}})).stdout.trim();
async function address(domain) {
  return /(\d+(?:\.\d+){3})\//.exec(await virsh('domifaddr', domain))?.[1];
}

function sshArgs(vm, ip) {
  return ['-F', 'none', '-i', file('key'), '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5',
    '-o', `UserKnownHostsFile=${file('known_hosts')}`, '-o', 'StrictHostKeyChecking=yes', '-o', 'HostKeyAlias=coplay-vm',
    '-o', 'ServerAliveInterval=15', '-l', vm.user, ip];
}

// A stored process ID can be reused by an unrelated process, so compare the command as well.
async function alive(name) {
  try {
    const {pid, mark} = await json(`${name}.json`);
    return (await readFile(`/proc/${pid}/cmdline`, 'utf8')).includes(mark) ? pid : undefined;
  } catch { return undefined; }
}
async function start(name, mark, command, args) {
  const log = await open(file(`${name}.log`), 'w', 0o600);
  const child = spawn(command, args, {detached: true, stdio: ['ignore', log.fd, log.fd], cwd: here});
  await new Promise((done, fail) => { child.once('spawn', done); child.once('error', fail); });
  child.unref();
  await log.close();
  await writeFile(file(`${name}.json`), JSON.stringify({pid: child.pid, mark}));
}
async function stop(name) {
  const pid = await alive(name);
  if (pid) {
    process.kill(pid);
    await until(`the ${name} to stop`, 10, async () => !await alive(name));
  }
  await rm(file(`${name}.json`), {force: true});
}

const chrome = () => fetch(`http://127.0.0.1:${port}/json/version`, {signal: AbortSignal.timeout(2000)})
  .then(reply => reply.ok, () => false);
function send(code) {
  return new Promise((done, fail) => {
    const client = net.connect({path: sock, allowHalfOpen: true}, () => client.end(code));
    let out = '';
    client.on('data', data => { out += data; });
    client.on('end', () => out.startsWith('ERR ') ? fail(new Error(out.slice(4))) : done(out));
    client.on('error', () => fail(new Error('Not connected. Run "npm run live -- up" first.')));
  });
}

// Returns the address of this computer on the network of the virtual machine.
async function hostAddress(domain) {
  const network = /^\s*\S+\s+network\s+(\S+)/m.exec(await virsh('domiflist', domain))?.[1];
  return network && /<ip address=['"]([\d.]+)['"]/.exec(await virsh('net-dumpxml', network))?.[1];
}

async function setup({share, domain, host}) {
  if (!share) throw new Error('Specify the shared folder with --share DIR');
  if (!domain) throw new Error('Specify the virtual machine with --domain NAME');
  share = resolve(share);
  await virsh('dominfo', domain);
  host ??= await hostAddress(domain);
  if (!host || !net.isIPv4(host)) throw new Error('Specify the address of this computer with --host ADDRESS');
  await mkdir(folder, {recursive: true, mode: 0o700});
  await chmod(folder, 0o700);
  if (!existsSync(file('key'))) await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'coplay-live', '-f', file('key')]);
  await copyFile(join(here, 'setup.ps1'), join(share, 'setup.ps1'));
  await copyFile(file('key.pub'), join(share, 'coplay-live.pub'));
  await writeFile(file('config.json'), JSON.stringify({share, domain}));
  console.log('In Windows, open Terminal as administrator, change to the shared folder and run:\n\n'
    + `  powershell -ExecutionPolicy Bypass -File setup.ps1 -HostAddress ${host}\n\nThen run: npm run live -- up`);
}

async function up() {
  const {share, domain} = await config();
  if (await alive('daemon')) console.log('The connection is already open. Another person or agent may be using it.');
  const state = await virsh('domstate', domain);
  if (state === 'shut off') {
    await virsh('start', domain);
    await virsh('metadata', domain, '--live', '--uri', started, '--key', 'coplay', '--set', '<started/>');
  }
  else if (state !== 'running') throw new Error(`The virtual machine is ${state}`);
  const result = join(share, 'coplay-live.json');
  if (!existsSync(result)) throw new Error('Run setup.ps1 in Windows first');
  const vm = JSON.parse(await readFile(result, 'utf8'));
  if (!/^\w+$/.test(vm.user) || !/^ssh-ed25519 [\w+/=]+$/.test(vm.hostKey)) {
    throw new Error('coplay-live.json is invalid');
  }
  await writeFile(file('known_hosts'), `coplay-vm ${vm.hostKey}\n`);
  const ip = await until('the network address of Windows', 180, () => address(domain));
  let reason = '';
  await until('SSH', 180, () => run('ssh', [...sshArgs(vm, ip), 'exit']).then(() => true, error => {
    if (error.stderr !== reason) console.error(reason = error.stderr);
    return false;
  }));
  // After Windows restarts, the previous tunnel can remain open for up to a minute.
  if (await alive('tunnel') && !await chrome()) await stop('tunnel');
  if (!await alive('tunnel')) {
    const forward = `127.0.0.1:${port}:127.0.0.1:9333`;
    await start('tunnel', forward, 'ssh', ['-N', '-o', 'ExitOnForwardFailure=yes', '-L', forward, ...sshArgs(vm, ip)]);
    await wait(1000);
    // Otherwise the daemon could connect to a different browser on the same port.
    if (!await alive('tunnel')) throw new Error(`The tunnel closed. See ${file('tunnel.log')}`);
  }
  // Chrome starts when Windows signs in to the test account.
  await until(`Chrome. Check that the ${vm.user} account is signed in to Windows`, 180, chrome);
  if (!await alive('daemon')) {
    await start('daemon', 'daemon.mjs', process.execPath, [join(here, 'daemon.mjs')]);
    await until(`the browser connection. See ${file('daemon.log')}`, 30, () => send('return "ready"').then(() => true, () => false));
  }
  await status();
}

async function status() {
  const {domain} = await config();
  console.log(`Windows: ${await virsh('domstate', domain)}`);
  console.log(`Tunnel: ${await alive('tunnel') ? 'running' : 'stopped'}`);
  console.log(`Chrome: ${await chrome() ? 'reachable' : 'unreachable'}`);
  console.log(`Peacock players open: ${await send('return String(peacock().length)').catch(() => 'not connected')}`);
}

async function probe([seconds, name = 'probe']) {
  if (!(Number(seconds) > 0) || !/^[\w-]+$/.test(name)) throw new Error('Specify a number of seconds and a simple name');
  const result = await send(`const seconds = ${Number(seconds)};\n${await readFile(join(here, 'probe.js'), 'utf8')}`);
  const output = resolve(here, '../../.local/live', `${name}-${new Date().toISOString().replaceAll(':', '.')}.json`);
  await mkdir(resolve(output, '..'), {recursive: true});
  await writeFile(output, result, {mode: 0o600});
  console.log(output);
}

async function down({keep, shutdown}) {
  if (keep && shutdown) throw new Error('Specify either --keep or --shutdown');
  const {domain} = await config();
  const ours = (await virsh('metadata', domain, '--live', '--uri', started).catch(() => '')).includes('started');
  // A daemon that was started manually uses the same socket and controls other browsers.
  if (await alive('daemon')) {
    await send('const session = await browser.newBrowserCDPSession(); await session.send("Browser.close"); return "closed"').catch(() => {});
    await stop('daemon');
    await rm(sock, {force: true});
  }
  await stop('tunnel');
  if (keep) return;
  if (await virsh('domstate', domain) !== 'running') console.log('Windows is not running');
  else if (ours || shutdown) {
    await virsh('shutdown', domain);
    await until('Windows to shut down', 180, async () => await virsh('domstate', domain) === 'shut off');
    console.log('Windows is shut down');
  } else console.log('Windows was not started by "up", so it keeps running');
}

const {values, positionals: [command, ...rest]} = parseArgs({allowPositionals: true, options: {
  share: {type: 'string'}, domain: {type: 'string'}, host: {type: 'string'}, keep: {type: 'boolean'}, shutdown: {type: 'boolean'},
}});
try {
  switch (command) {
    case 'setup': await setup(values); break;
    case 'up': await up(); break;
    case 'status': await status(); break;
    case 'run': console.log(await send(await new Response(process.stdin).text())); break;
    case 'probe': await probe(rest); break;
    case 'down': await down(values); break;
    default: console.log(usage);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
