import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { ensureFiles } from '../http';
import { javaEnv } from '../java';
import { paths } from '../paths';
import type { Reference } from './reference';

/**
 * Turns a compiled class of the game back into Java code, for the AI in Studio to read how the game
 * itself does something: how a furnace counts down, saves and tells the screen. A class's outline
 * says what there is to call, and this says what happens inside.
 *
 * The decompiler is Vineflower, one jar that runs on the game's own Java. It is only ever given
 * classes out of the jars the mod is built against, one source file's worth at a time, and what it
 * writes is kept, so a class is worked out once.
 */

const DECOMPILER = { version: '1.12.0', sha1: '85570609a0a5941a7d2918b6260b209de810f66f' };
/** Maven Central, and Google's copy of it for when that one doesn't answer. The file is checked either way. */
const DECOMPILER_FROM = ['https://repo1.maven.org/maven2', 'https://maven-central.storage-download.googleapis.com/maven2'];
/** A class that takes longer than this is given up on. Most take a second or two. */
const PATIENCE = 3 * 60_000;

/** Something about a class that kept its code from being shown. The text is for the AI. */
export class NoCode extends Error {}

export async function ensureDecompiler(signal?: AbortSignal): Promise<string> {
  const { version, sha1 } = DECOMPILER;
  const path = join(paths.cache, 'studio', `vineflower-${version}.jar`);
  let failure: unknown;
  for (const from of DECOMPILER_FROM) {
    try {
      await ensureFiles([{ urls: [`${from}/org/vineflower/vineflower/${version}/vineflower-${version}.jar`], path, sha1 }], { signal, verify: true });
      return path;
    } catch (error) {
      signal?.throwIfAborted();
      failure = error;
    }
  }
  throw new Error("Couldn't download the decompiler. Check your connection and try again.", { cause: failure });
}

function run(java: string, args: string[], cwd: string, signal?: AbortSignal): Promise<{ code: number | null; output: string }> {
  return new Promise((done, fail) => {
    const child = spawn(java.replace(/javaw\.exe$/i, 'java.exe'), args, { cwd, env: javaEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal, timeout: PATIENCE });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (chunk: string) => (output = (output + chunk).slice(-4000)));
    child.once('error', (error) => fail(signal?.aborted ? (signal.reason as Error) : new NoCode(`The decompiler couldn't be started: ${error.message}`)));
    child.once('close', (code) => done({ code, output }));
  });
}

export interface Decompiled {
  /** The class the source file is of: the outer one, when a class inside it was asked for. */
  path: string;
  code: string;
}

/**
 * The Java code of a class the mod is built against, together with the classes written inside it.
 * Nothing, when no jar has the class.
 */
export async function codeOf(reference: Reference, path: string, java: string, signal?: AbortSignal): Promise<Decompiled | undefined> {
  const family = await reference.family(path);
  if (!family) return undefined;
  const [outer] = family.keys() as unknown as [string];
  const hash = createHash('sha1').update(DECOMPILER.version);
  for (const [name, data] of family) hash.update(name).update(data);
  const dir = join(paths.cache, 'studio', 'code');
  const kept = join(dir, `${hash.digest('hex')}.java`);
  const before = await readFile(kept, 'utf8').catch(() => undefined);
  if (before !== undefined) return { path: outer, code: before };

  const jar = await ensureDecompiler(signal);
  const work = join(dir, `work-${randomBytes(6).toString('hex')}`);
  try {
    await mkdir(join(work, 'in'), { recursive: true });
    await mkdir(join(work, 'out'));
    for (const [name, data] of family) await writeFile(join(work, 'in', basename(name)), data);
    const { code, output } = await run(java, ['-jar', jar, '-log=ERROR', join(work, 'in'), join(work, 'out')], work, signal);
    signal?.throwIfAborted();
    const written = (await readdir(join(work, 'out'), { recursive: true })).find((name) => name.endsWith('.java'));
    if (!written) {
      const why = output.trim().split(/\r?\n/).filter((line) => !line.startsWith('Picked up ')).slice(-3).join(' ');
      throw new NoCode(`The decompiler couldn't make code of ${outer}${code === 0 || !why ? '.' : `: ${why}`} read_game still shows its outline.`);
    }
    const text = (await readFile(join(work, 'out', written), 'utf8')).replace(/\r\n/g, '\n');
    await writeFile(join(work, 'done.java'), text);
    await rename(join(work, 'done.java'), kept);
    return { path: outer, code: text };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
