import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { chmod, mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { eachLimit, hashFile, readJson, writeJson } from './files';
import { paths } from './paths';

export class HttpError extends Error {
  constructor(readonly status: number, readonly url: string) {
    super(`${new URL(url).host} answered with ${status}`);
  }
}

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const stop = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });

/** A 4xx will not get better by asking again, except for "slow down". */
const worthRetrying = (error: unknown) =>
  !(error instanceof HttpError) || error.status >= 500 || error.status === 429 || error.status === 408;

export async function retry<T>(run: (attempt: number) => Promise<T>, tries: number, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run(attempt);
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (attempt + 1 >= tries || !worthRetrying(error)) throw error;
      await wait(400 * 2 ** attempt, signal);
    }
  }
}

/** Turns "fetch failed" into something a person can act on. */
export function offlineMessage(url: string): string {
  return `Couldn't reach ${new URL(url).host}. Check your connection and try again.`;
}

export async function fetchJson<T>(
  url: string,
  options: { init?: RequestInit; signal?: AbortSignal; tries?: number; timeout?: number } = {},
): Promise<T> {
  const { init, signal, tries = 3 } = options;
  try {
    return await retry(
      async () => {
        const timeout = AbortSignal.timeout(options.timeout ?? 15_000);
        const response = await globalThis.fetch(url, {
          ...init,
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        // 204 is an answer without anything in it, and asking again won't change that.
        if (!response.ok || response.status === 204) throw new HttpError(response.status, url);
        return (await response.json()) as T;
      },
      tries,
      signal,
    );
  } catch (error) {
    if (signal?.aborted || error instanceof HttpError || error instanceof SyntaxError) throw error;
    throw new Error(offlineMessage(url), { cause: error });
  }
}

/** Fetches a list and keeps a copy on disk, which is used when the network is not there. The patience is for when there is no copy yet. */
export async function fetchCached<T>(name: string, url: string, maxAgeMs = 10 * 60_000, patience: { tries?: number; timeout?: number } = {}): Promise<T> {
  const file = join(paths.cache, `${name}.json`);
  const age = await stat(file).then((s) => Date.now() - s.mtimeMs, () => Infinity);
  const cached = age < Infinity ? await readJson<T>(file) : undefined;
  if (cached && age < maxAgeMs) return cached;
  try {
    // With a copy at hand there is no point in waiting long for a newer one.
    const fresh = await fetchJson<T>(url, cached ? { tries: 1, timeout: 4000 } : patience);
    await writeJson(file, fresh);
    return fresh;
  } catch (error) {
    if (cached) return cached;
    throw error;
  }
}

export interface RemoteFile {
  /** Tried in order. */
  urls: string[];
  path: string;
  sha1?: string;
  sha512?: string;
  size?: number;
  executable?: boolean;
}

export interface DownloadOptions {
  signal?: AbortSignal;
  /** Hash files that are already there instead of only comparing their size. */
  verify?: boolean;
  /** Waits while a game is running, if that setting is on. */
  background?: boolean;
  onProgress?: (files: number, bytes: number) => void;
}

/** Lets background downloads wait while a game is running. */
export const gate = {
  closed: false,
  waiting: [] as (() => void)[],
  set(closed: boolean) {
    this.closed = closed;
    if (!closed) this.waiting.splice(0).forEach((go) => go());
  },
  async pass(signal?: AbortSignal) {
    while (this.closed) {
      signal?.throwIfAborted();
      await Promise.race([new Promise<void>((go) => this.waiting.push(go)), wait(1000, signal)]);
    }
  },
};

async function isGood(file: RemoteFile, verify: boolean): Promise<boolean> {
  const info = await stat(file.path).catch(() => undefined);
  if (!info?.isFile()) return false;
  if (file.size !== undefined && info.size !== file.size) return false;
  if (!verify && file.size !== undefined) return true;
  if (file.sha512) return (await hashFile(file.path, 'sha512')) === file.sha512;
  if (file.sha1) return (await hashFile(file.path)) === file.sha1;
  return info.size > 0;
}

let counter = 0;

async function download(file: RemoteFile, signal: AbortSignal | undefined, onBytes: (n: number) => void) {
  await mkdir(dirname(file.path), { recursive: true });
  const temp = `${file.path}.${process.pid}-${counter++}.part`;
  let received = 0;
  try {
    await retry(
      async (attempt) => {
        onBytes(-received);
        received = 0;
        const url = file.urls[attempt % file.urls.length]!;
        // Give up on a connection that has gone quiet, however large the file is.
        const stall = new AbortController();
        let timer = setTimeout(() => stall.abort(new Error('Timed out')), 20_000);
        try {
          const response = await globalThis.fetch(url, {
            signal: signal ? AbortSignal.any([signal, stall.signal]) : stall.signal,
          });
          if (!response.ok || !response.body) throw new HttpError(response.status, url);
          const hash = createHash(file.sha512 ? 'sha512' : 'sha1');
          const meter = new Transform({
            transform(chunk: Buffer, _encoding, done) {
              clearTimeout(timer);
              timer = setTimeout(() => stall.abort(new Error('Timed out')), 20_000);
              hash.update(chunk);
              received += chunk.length;
              onBytes(chunk.length);
              done(null, chunk);
            },
          });
          await pipeline(Readable.fromWeb(response.body as never), meter, createWriteStream(temp));
          const expected = file.sha512 ?? file.sha1;
          if (expected && hash.digest('hex') !== expected) throw new Error(`${url} arrived damaged`);
        } finally {
          clearTimeout(timer);
        }
      },
      Math.max(4, file.urls.length),
      signal,
    );
    if (file.executable) await chmod(temp, 0o755);
    await rename(temp, file.path);
  } catch (error) {
    onBytes(-received);
    await rm(temp, { force: true });
    if (signal?.aborted) throw signal.reason;
    if (error instanceof HttpError) throw error;
    const damaged = error instanceof Error && error.message.endsWith('arrived damaged');
    throw damaged ? error : new Error(offlineMessage(file.urls[0]!), { cause: error });
  }
}

/** Makes sure every file is present and correct, downloading only what is not. */
export async function ensureFiles(files: RemoteFile[], options: DownloadOptions = {}): Promise<void> {
  const { signal, verify = true, background, onProgress } = options;
  const unique = [...new Map(files.map((f) => [f.path, f])).values()];
  let done = 0;
  let bytes = 0;
  const report = () => onProgress?.(done, bytes);
  const missing: RemoteFile[] = [];

  await eachLimit(unique, 16, async (file) => {
    signal?.throwIfAborted();
    if (await isGood(file, verify)) {
      done++;
      bytes += file.size ?? 0;
      report();
    } else missing.push(file);
  });

  await eachLimit(missing, 24, async (file) => {
    if (background) await gate.pass(signal);
    signal?.throwIfAborted();
    await download(file, signal, (n) => {
      bytes += n;
      report();
    });
    done++;
    report();
  });
}
