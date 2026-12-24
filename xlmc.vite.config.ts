import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, loadEnv } from 'vite';

const { version } = JSON.parse(readFileSync(resolve(import.meta.dirname, 'package.json'), 'utf8')) as { version: string };

/**
 * Builds xlmc into one file that Node runs as it is. Electron has no part in it. The file holds the
 * launcher itself too, which xlmc runs without a window when the desktop app isn't open.
 */
export default defineConfig(({ mode }) => {
  // The same .env the desktop app reads its client ID from.
  const env = loadEnv(mode, import.meta.dirname, 'MAIN_VITE_');
  return {
    resolve: { alias: { '@shared': resolve(import.meta.dirname, 'src/shared') } },
    define: {
      __XLMC_VERSION__: JSON.stringify(version),
      __XLMC_CLIENT_ID__: JSON.stringify(env.MAIN_VITE_AZURE_CLIENT_ID ?? ''),
    },
    // Everything goes into the one file, the packages it uses included.
    ssr: { noExternal: true },
    build: {
      ssr: resolve(import.meta.dirname, 'src/cli/index.ts'),
      outDir: resolve(import.meta.dirname, 'out/cli'),
      target: 'node24',
      minify: false,
      rollupOptions: { output: { format: 'es', entryFileNames: 'xlmc.js', banner: '#!/usr/bin/env node', inlineDynamicImports: true } },
    },
  };
});
