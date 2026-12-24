import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, relative, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';

export async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false);
}

export async function readJson<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

/** Replaces the file in one step, so a crash never leaves half a file behind. A mode says who may read it. */
export async function writeFileSafe(path: string, data: string | Uint8Array, mode?: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await writeFile(temp, data, { mode });
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

export const writeJson = (path: string, value: unknown, mode?: number) =>
  writeFileSafe(path, JSON.stringify(value, null, 2), mode);

export async function hashFile(path: string, algorithm: 'sha1' | 'sha256' | 'sha512' = 'sha1'): Promise<string> {
  const hash = createHash(algorithm);
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

/** What Finder and Explorer leave in a folder just by showing it. */
const LEFTOVERS = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

/** A SHA-256 for the names and contents of all files in a folder, at any depth. */
export async function hashFolder(dir: string): Promise<string> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  const names = entries
    .filter((e) => e.isFile() && !LEFTOVERS.has(e.name))
    .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join('/'))
    .sort();
  const files: [name: string, sha256: string][] = [];
  await eachLimit(names, 16, async (name, i) => void (files[i] = [name, await hashFile(join(dir, name), 'sha256')]));
  return createHash('sha256').update(JSON.stringify(files)).digest('hex');
}

/** Joins an untrusted relative path to a folder and refuses anything that would leave it. */
export function joinInside(base: string, relative: string): string {
  const clean = normalize(relative.replaceAll('\\', '/'));
  const escapes = clean === '..' || clean.startsWith(`..${sep}`) || clean.startsWith('../');
  if (!relative || relative.includes('\0') || isAbsolute(clean) || /^[a-z]:/i.test(clean) || escapes) {
    throw new Error(`Unsafe path in archive: ${relative}`);
  }
  return join(base, clean);
}

/** Accepts one file or folder name and nothing that could point elsewhere. */
export function plainName(name: string): string {
  if (!name || name === '.' || name === '..' || /[/\\\0]/.test(name)) throw new Error(`Invalid name: ${name}`);
  return name;
}

export async function folderSize(dir: string): Promise<number> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  let total = 0;
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) total += await folderSize(path);
    else if (entry.isFile()) total += (await stat(path).catch(() => ({ size: 0 }))).size;
  }
  return total;
}

/** Runs a task for every item with a limited number in flight. Stops at the first failure. */
export async function eachLimit<T>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        await task(items[index]!, index);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}
