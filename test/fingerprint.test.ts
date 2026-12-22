import { mkdir, mkdtemp, readFile, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { fingerprint } from '../src/main/fingerprint';

async function build(files: Record<string, string>): Promise<string> {
  const out = await mkdtemp(join(tmpdir(), 'xl-'));
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(out, name, '..'), { recursive: true });
    await writeFile(join(out, name), text);
  }
  return out;
}
const code = { 'main/index.js': 'a', 'main/chunks/b.js': 'b', 'preload/index.cjs': 'c' };

it('gives the same native code the same ID, whatever else changed', async () => {
  const first = await fingerprint(await build({ ...code, 'main/build.json': '{"label":"1 (aaaaaaa)"}', 'renderer/index.html': 'x' }));
  const second = await fingerprint(await build({ 'renderer/index.html': 'y', 'main/build.json': '{"label":"1 (bbbbbbb)"}', ...code }));
  expect(first.id).toMatch(/^[0-9a-f]{7}$/);
  expect(second.id).toBe(first.id);
  expect(Object.keys(first.files)).toEqual(['main/build.json', 'main/chunks/b.js', 'main/index.js', 'preload/index.cjs']);
});

it('changes with the code, a renamed file included, and knows when it was built', async () => {
  const out = await build(code);
  const { id } = await fingerprint(out);
  expect((await fingerprint(await build({ ...code, 'preload/index.cjs': 'd' }))).id).not.toBe(id);
  expect((await fingerprint(await build({ 'main/other.js': 'a', 'main/chunks/b.js': 'b', 'preload/index.cjs': 'c' }))).id).not.toBe(id);
  for (const name of Object.keys(code)) await utimes(join(out, name), 1000, 1000);
  await utimes(join(out, 'preload/index.cjs'), 2000, 2000);
  expect((await fingerprint(out)).built).toBe(2_000_000);
});

it('is understood by both dev scripts', async () => {
  const number = async (name: string) => /^const PROTOCOL = (\d+);$/m.exec(await readFile(join(import.meta.dirname, '../scripts', name), 'utf8'))?.[1];
  expect(await number('remote.mjs')).toBeDefined();
  expect(await number('native.mjs')).toBe(await number('remote.mjs'));
});
