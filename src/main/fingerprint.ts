import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

/** Version and commit of a build, written next to the main process. See electron.vite.config.ts. */
export const BUILD_FILE = 'main/build.json';

export interface Fingerprint {
  /** Seven characters that stand for the native code. The same code always gives the same ones. */
  id: string;
  /** When the newest file was built. */
  built: number;
  /** Path and SHA-256 of every file, the build file included. */
  files: Record<string, string>;
}

/**
 * Identifies the built main process and preload by their contents. Both the app and
 * scripts/remote.mjs use this, so the ID they show for the same code is the same.
 */
export async function fingerprint(out: string): Promise<Fingerprint> {
  const names: string[] = [];
  for (const part of ['main', 'preload']) {
    for (const entry of await readdir(join(out, part), { withFileTypes: true, recursive: true })) {
      if (entry.isFile()) names.push(join(entry.parentPath, entry.name).slice(out.length + 1).replaceAll('\\', '/'));
    }
  }
  const files: Fingerprint['files'] = {};
  let built = 0;
  for (const name of names.sort()) {
    const path = join(out, name);
    files[name] = createHash('sha256').update(await readFile(path)).digest('hex');
    built = Math.max(built, (await stat(path)).mtimeMs);
  }
  // A new commit alone is no new native code.
  const code = Object.entries(files).filter(([name]) => name !== BUILD_FILE);
  return { id: createHash('sha256').update(JSON.stringify(code)).digest('hex').slice(0, 7), built, files };
}
