import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { joinInside, plainName } from '../src/main/core/files';
import { ensureFiles } from '../src/main/core/http';
import { openZip, writeZip } from '../src/main/core/zip';

let dir = '';
beforeEach(async () => void (dir = await mkdtemp(join(tmpdir(), 'xl-'))));
afterEach(() => vi.unstubAllGlobals());
const sha1 = (text: string) => createHash('sha1').update(text).digest('hex');

it('never lets an archive write outside its folder', () => {
  expect(joinInside('/base', 'mods/a.jar')).toBe(join('/base', 'mods', 'a.jar'));
  for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'C:\\x', '..\\..\\x', '', 'a\0b']) expect(() => joinInside('/base', bad), bad).toThrow();
  for (const bad of ['..', 'a/b', 'a\\b', '']) expect(() => plainName(bad), bad).toThrow();
});

it('writes zips that can be read back', async () => {
  const path = join(dir, 'a.zip');
  await writeZip(path, [{ name: 'a/ü.txt', data: () => Buffer.from('hello'.repeat(1000)) }, { name: 'empty', data: () => Buffer.alloc(0) }]);
  const zip = await openZip(path);
  expect(zip.names).toEqual(['a/ü.txt', 'empty']);
  expect((await zip.read('a/ü.txt')).toString()).toBe('hello'.repeat(1000));
  zip.close();
});

describe('downloads', () => {
  const file = (body: string, urls = ['https://one.example/f']) => ({ urls, path: join(dir, 'sub/f'), sha1: sha1(body), size: body.length });

  it('keeps good files and replaces damaged ones', async () => {
    const fetch = vi.fn(async () => new Response('good'));
    vi.stubGlobal('fetch', fetch);
    await ensureFiles([file('good')]);
    await ensureFiles([file('good')]);
    expect(fetch).toHaveBeenCalledTimes(1);
    await writeFile(join(dir, 'sub/f'), 'evil');
    await ensureFiles([file('good')]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await readFile(join(dir, 'sub/f'), 'utf8')).toBe('good');
  });
  it('tries again, moves on to the next address and counts bytes once', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.includes('one') ? new Response('', { status: 503 }) : new Response('good'))));
    let last: [number, number] = [0, 0];
    await ensureFiles([file('good', ['https://one.example/f', 'https://two.example/f'])], { onProgress: (n, b) => (last = [n, b]) });
    expect(last).toEqual([1, 4]);
  });
  it('refuses a file with the wrong content and leaves nothing behind', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('evil')));
    await expect(ensureFiles([file('good')])).rejects.toThrow('damaged');
    expect(await readdir(join(dir, 'sub'))).toEqual([]);
  }, 10_000);
  it('stops when cancelled', async () => {
    const abort = new AbortController();
    vi.stubGlobal('fetch', vi.fn(async () => {
      abort.abort(new Error('Cancelled'));
      throw new TypeError('fetch failed');
    }));
    await expect(ensureFiles([file('good')], { signal: abort.signal })).rejects.toThrow('Cancelled');
  });
});
