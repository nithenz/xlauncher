import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const { version } = JSON.parse(readFileSync(resolve(import.meta.dirname, 'package.json'), 'utf8')) as { version: string };

/** Builds xlmc into one file that Node runs as it is. Electron has no part in it. */
export default defineConfig({
  resolve: { alias: { '@shared': resolve(import.meta.dirname, 'src/shared') } },
  define: { __XLMC_VERSION__: JSON.stringify(version) },
  build: {
    ssr: resolve(import.meta.dirname, 'src/cli/index.ts'),
    outDir: resolve(import.meta.dirname, 'out/cli'),
    target: 'node24',
    minify: false,
    rollupOptions: { output: { format: 'es', entryFileNames: 'xlmc.js', banner: '#!/usr/bin/env node' } },
  },
});
