// Runs in the devcontainer: serves the UI with live reload, and hands the built native code
// (main process and preload) to `npm run dev:native` on the computer with the screen.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { resolveConfig } from 'electron-vite';
import { build, createLogger, createServer, mergeConfig } from 'vite';
import { fingerprint } from '../src/main/fingerprint.ts';

/**
 * How this script and native.mjs talk to each other. Raise it in both when one of them would
 * misunderstand the other's older version: a new address, or a field that moved or changed its
 * meaning. Extra fields are fine without it.
 */
const PROTOCOL = 1;

const root = resolve(import.meta.dirname, '..');
const out = join(root, 'out');
const port = Number(process.env.XL_PORT ?? 5173);
const log = createLogger('info', { prefix: '[remote]' });
const require = createRequire(import.meta.url);
const app = require('../package.json');
const electron = require('electron/package.json').version;

process.env.NODE_ENV_ELECTRON_VITE = 'development';
const { config } = await resolveConfig({ root }, 'serve', 'development');

const listeners = new Set();
/** The last complete build, kept in memory: on disk a rebuild can be halfway through at any moment. */
let current;

async function readBundle() {
  const { id, built, files } = await fingerprint(out);
  const data = new Map();
  for (const [name, hash] of Object.entries(files)) {
    data.set(name, await readFile(join(out, name)));
    if (createHash('sha256').update(data.get(name)).digest('hex') !== hash) throw new Error(`${name} changed while reading`);
  }
  // A build that failed can leave nothing behind. The window keeps the last one that worked.
  if (!data.has('main/index.js') || !data.has('preload/index.cjs')) throw new Error('The build is not complete');
  const { name, productName, version } = app;
  return { id, data, manifest: JSON.stringify({ protocol: PROTOCOL, id, built, app: { name, productName, version }, electron, files }) };
}

async function update() {
  // Failing to read it means the next rebuild has already begun, and that one ends up here as well.
  const next = await readBundle().catch(() => undefined);
  if (!next) return;
  const before = current?.id;
  current = next;
  if (next.id === before) return;
  log.info(before ? `native build ${before} is now ${next.id}, telling the client` : `native build ${next.id}`, { timestamp: true });
  for (const response of listeners) response.write(`${next.id}\n`);
}

/** One at a time, so an older build can never replace a newer one. */
let updates = Promise.resolve();
const announce = () => (updates = updates.then(update));

/** Builds one part now and again on every change. Resolves after the first build. */
const watch = (options) =>
  new Promise((done, fail) => {
    const hook = { name: 'remote-announce', closeBundle: () => { done(); void ready.then(announce); } };
    build(mergeConfig(options, { build: { watch: {} }, plugins: [hook] })).catch(fail);
  });

let open;
const ready = new Promise((go) => (open = go));
await Promise.all([watch(config.main), watch(config.preload)]);

const native = {
  name: 'remote-native',
  configureServer(server) {
    server.middlewares.use('/__native', (request, response) => {
      const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname.slice(1));
      if (path === 'events') {
        response.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
        response.write(`${current?.id ?? ''}\n`);
        listeners.add(response);
        const beat = setInterval(() => response.write('\n'), 15_000);
        request.on('close', () => {
          clearInterval(beat);
          listeners.delete(response);
        });
        return;
      }
      if (!current) return response.writeHead(503).end();
      if (path === 'bundle.json') return response.setHeader('Content-Type', 'application/json').end(current.manifest);
      // Only files that are part of the bundle are ever served.
      if (!current.data.has(path)) return response.writeHead(404).end();
      response.end(current.data.get(path));
    });
  },
};

const server = await createServer(
  mergeConfig(config.renderer, {
    plugins: [native],
    // Loopback only. The SSH tunnel is what makes it reachable from outside.
    server: { host: '127.0.0.1', port, strictPort: true },
  }),
);
await server.listen();
open();
await announce();

log.info(`serving on http://127.0.0.1:${port} (Electron ${electron})`);
log.info('On your own computer, forward the port and start the client:');
log.info(`  ssh -N -L ${port}:127.0.0.1:${port} <devcontainer>`);
log.info(`  npm run dev:native${port === 5173 ? '' : ` -- ${port}`}`);
