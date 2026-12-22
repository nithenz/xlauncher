// Runs in the devcontainer: serves the UI with live reload, and hands the built native code
// (main process and preload) to `npm run dev:native` on the computer with the screen.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { resolveConfig } from 'electron-vite';
import { build, createLogger, createServer, mergeConfig } from 'vite';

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
let state = '';

async function bundle() {
  const files = {};
  for (const part of ['main', 'preload']) {
    for (const entry of await readdir(join(out, part), { withFileTypes: true, recursive: true })) {
      if (!entry.isFile()) continue;
      const path = join(entry.parentPath, entry.name);
      files[path.slice(out.length + 1).replaceAll('\\', '/')] = createHash('sha256').update(await readFile(path)).digest('hex');
    }
  }
  return { app: { name: app.name, productName: app.productName, version: app.version }, electron, files };
}

async function announce() {
  const next = createHash('sha256').update(JSON.stringify(await bundle())).digest('hex');
  if (next === state) return;
  if (state) log.info('native code changed, telling the client', { timestamp: true });
  state = next;
  for (const response of listeners) response.write(`${state}\n`);
}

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
    server.middlewares.use('/__native', async (request, response) => {
      const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname.slice(1));
      if (path === 'events') {
        response.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
        response.write(`${state}\n`);
        listeners.add(response);
        const beat = setInterval(() => response.write('\n'), 15_000);
        request.on('close', () => {
          clearInterval(beat);
          listeners.delete(response);
        });
        return;
      }
      const current = await bundle();
      if (path === 'bundle.json') return response.setHeader('Content-Type', 'application/json').end(JSON.stringify(current));
      // Only files that are part of the bundle are ever served.
      if (!Object.hasOwn(current.files, path)) return response.writeHead(404).end();
      response.end(await readFile(join(out, path)));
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
