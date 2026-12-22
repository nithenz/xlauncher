import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate as pause } from 'node:timers/promises';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';

const unzip = promisify(gunzip);
const MAX_FILE = 32 * 1024 ** 2;
/** Milliseconds. Years of logs can take longer than anyone waits for a name. */
const MAX_TIME = 15_000;
/** Most of a world's size, and there are no names in it worth the time. */
const SKIP = /^(region|entities|poi|DIM-?\d+|dimensions|datapacks|generated|advancements|stats)$/;

/** The UUID Minecraft gives someone who plays without an account. It is made from the name alone. */
export function offlineId(name: string): string {
  const bytes = createHash('md5').update(`OfflinePlayer:${name}`).digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x30;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  return bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
}

/** Every file under a folder, without the chunks. */
export async function filesIn(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const found = await Promise.all(entries.map((e) => {
    if (e.isDirectory()) return SKIP.test(e.name) ? [] : filesIn(join(dir, e.name));
    return e.isFile() ? [join(dir, e.name)] : [];
  }));
  return found.flat();
}

/** The game's logs, the latest first. */
export async function logsIn(dir: string): Promise<string[]> {
  const names = (await readdir(dir).catch(() => [])).filter((name) => /\.log(\.gz)?$/.test(name));
  const timed = await Promise.all(names.map(async (name) => ({ path: join(dir, name), at: (await stat(join(dir, name)).catch(() => undefined))?.mtimeMs ?? 0 })));
  return timed.sort((a, b) => b.at - a.at).map((f) => f.path);
}

/**
 * A UUID can't be turned back into a name, but any name can be turned into its UUID. So this tries every
 * word in the files that could be a name. What matches is certain, wherever the word came from.
 */
export async function offlineNames(ids: string[], files: string[]): Promise<Record<string, string>> {
  const wanted = new Set(ids.map((id) => id.toLowerCase()));
  const names: Record<string, string> = {};
  const tried = new Set<string>();
  const end = Date.now() + MAX_TIME;
  let words = 0;
  for (const file of files) {
    if (!wanted.size || Date.now() > end) break;
    try {
      if ((await stat(file)).size > MAX_FILE) continue;
      const raw = await readFile(file);
      const data = raw[0] === 0x1f && raw[1] === 0x8b ? await unzip(raw, { maxOutputLength: MAX_FILE }) : raw;
      for (const [word] of data.toString('latin1').matchAll(/\w+/g)) {
        // The rest of the launcher gets its turn in between.
        if (++words % 10_000 === 0) await pause();
        if (word.length < 2 || word.length > 16 || tried.has(word)) continue;
        tried.add(word);
        const id = offlineId(word);
        if (wanted.delete(id)) names[id] = word;
      }
    } catch {
      // One unreadable file is no reason to skip the others.
    }
  }
  return names;
}
