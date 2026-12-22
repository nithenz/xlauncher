import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

/** Only for the built app: the dev server needs inline scripts and a socket to work. */
const contentPolicy = {
  name: 'content-policy',
  apply: 'build' as const,
  transformIndexHtml: () => [
    {
      tag: 'meta',
      attrs: {
        'http-equiv': 'Content-Security-Policy',
        content:
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; " +
          "img-src 'self' data: blob: xl: https://cdn.modrinth.com; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
      },
      injectTo: 'head-prepend' as const,
    },
  ],
};

/**
 * What the app shows as its version. A build of a tagged release is just "0.1.0-alpha.3". Anything
 * else also names its commit, "0.1.0-alpha.3 (ba3a865)", with a "+" for uncommitted changes.
 */
function buildInfo(): { label: string; commit?: string } {
  const cwd = import.meta.dirname;
  const { version } = JSON.parse(readFileSync(resolve(cwd, 'package.json'), 'utf8')) as { version: string };
  const git = (...args: string[]) => {
    try {
      return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return undefined;
    }
  };
  const commit = git('rev-parse', '--short', 'HEAD');
  if (!commit) return { label: version };
  const changed = git('status', '--porcelain') !== '';
  const released = !changed && git('tag', '--points-at', 'HEAD')?.split('\n').includes(`v${version}`);
  return {
    label: released ? version : `${version} (${commit}${changed ? '+' : ''})`,
    commit: `${commit}${changed ? ' with local changes' : ''}`,
  };
}

/** Kept outside the code, so the native build ID only changes when the code does. */
const buildFile = {
  name: 'build-file',
  generateBundle(this: { emitFile(file: { type: 'asset'; fileName: string; source: string }): void }) {
    this.emitFile({ type: 'asset', fileName: 'build.json', source: JSON.stringify(buildInfo()) });
  },
};

const alias = { '@shared': resolve(import.meta.dirname, 'src/shared') };

export default defineConfig({
  main: {
    resolve: { alias },
    plugins: [buildFile],
    build: { rollupOptions: { input: resolve(import.meta.dirname, 'src/main/index.ts') } },
  },
  preload: {
    resolve: { alias },
    build: {
      rollupOptions: {
        input: resolve(import.meta.dirname, 'src/preload/index.ts'),
        // A sandboxed preload has to be CommonJS.
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: resolve(import.meta.dirname, 'src/renderer'),
    resolve: { alias },
    plugins: [react(), contentPolicy],
    build: { rollupOptions: { input: resolve(import.meta.dirname, 'src/renderer/index.html') } },
  },
});
