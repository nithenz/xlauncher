// Runs on the computer with the screen: opens the real Electron window for a launcher whose code
// lives somewhere else. Everything comes from `npm run dev:remote` through one forwarded port, so
// this works from any checkout, whatever branch or worktree the devcontainer is on.
//
//   npm run dev:native              uses http://localhost:5173
//   npm run dev:native -- 5180      uses another local port
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve, sep } from 'node:path';

const port = Number(process.argv[2] ?? process.env.XL_PORT ?? 5173);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('Usage: npm run dev:native -- [port]');
  process.exit(1);
}
// This runs whatever it downloads, so it only ever listens to this computer's own end of the tunnel.
const base = `http://localhost:${port}`;
const folder = resolve(import.meta.dirname, '../node_modules/.cache/xlauncher-native');
const require = createRequire(import.meta.url);
const electron = require('electron');
const installed = require('electron/package.json').version;
const say = (text) => console.log(`[native] ${text}`);
const pause = (ms) => new Promise((go) => setTimeout(go, ms));

let child;
let running = '';
let warned = false;

async function fetchBundle() {
  const get = async (path) => {
    const response = await fetch(`${base}/__native/${path}`);
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    return response;
  };
  const bundle = await (await get('bundle.json')).json();
  if (bundle.electron !== installed && !warned) {
    warned = true;
    say(`the devcontainer uses Electron ${bundle.electron}, this checkout has ${installed}. Run "npm install" here to match.`);
  }
  await rm(folder, { recursive: true, force: true });
  for (const [name, hash] of Object.entries(bundle.files)) {
    const path = resolve(folder, name);
    if (!path.startsWith(folder + sep)) throw new Error(`Unexpected file: ${name}`);
    const data = Buffer.from(await (await get(encodeURI(name))).arrayBuffer());
    // A rebuild halfway through would mix two versions. Failing here just tries again.
    if (createHash('sha256').update(data).digest('hex') !== hash) throw new Error('the code changed while loading');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
  }
  await writeFile(join(folder, 'package.json'), JSON.stringify({ ...bundle.app, type: 'module', main: 'main/index.js' }));
}

function stop() {
  const old = child;
  child = undefined;
  if (!old || old.exitCode !== null) return Promise.resolve();
  return new Promise((done) => {
    old.once('exit', done);
    old.kill();
    setTimeout(() => old.kill('SIGKILL'), 4000).unref();
  });
}

async function restart(version) {
  await fetchBundle();
  await stop();
  running = version;
  say('starting');
  const own = spawn(electron, [folder], { stdio: 'inherit', env: { ...process.env, ELECTRON_RENDERER_URL: base } });
  child = own;
  own.on('exit', (code) => {
    // Quitting the app ends the script. A restart has already moved on to a new child.
    if (child === own) process.exit(code ?? 0);
  });
}

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void stop().then(() => process.exit(0)));

let waiting = false;
for (;;) {
  try {
    const response = await fetch(`${base}/__native/events`);
    if (!response.ok || !response.body) throw new Error(`the server answered ${response.status}`);
    waiting = false;
    const decoder = new TextDecoder();
    for await (const chunk of response.body) {
      const version = decoder.decode(chunk, { stream: true }).trim().split('\n').at(-1);
      if (version && version !== running) await restart(version);
    }
    throw new Error('the connection closed');
  } catch (error) {
    if (!waiting) say(`waiting for ${base} (${error.cause?.code ?? error.message}). Is "npm run dev:remote" running and the port forwarded?`);
    waiting = true;
    await pause(1000);
  }
}
