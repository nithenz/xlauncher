import { cp, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NewInstance } from '../src/shared/types';
import { toggleContent } from '../src/main/core/content';
import { instanceHash } from '../src/main/core/instance-hash';
import { createInstance, duplicateInstance, gameDir, getInstance, loadInstances, patchInstance } from '../src/main/core/instances';
import { setRoot } from '../src/main/core/paths';

const setup: NewInstance = { name: 'Petal Creek', scene: 'cherry', mc: '1.21.4', loader: 'fabric', loaderVersion: '0.16.9', ram: 4 };
const FILES = {
  'mods/sodium.jar': 'sodium 0.6.1',
  'mods/lithium.jar': 'lithium 0.14.3',
  'resourcepacks/faithful.zip': 'faithful',
  'resourcepacks/Mine/pack.mcmeta': '{}',
  'resourcepacks/Mine/assets/stone.png': 'stone',
  'shaderpacks/complementary.zip': 'complementary',
};
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'xl-hash-'));
  await setRoot(dir);
  await loadInstances();
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const hash = (id: string) => instanceHash(getInstance(id));
async function put(id: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    const path = join(gameDir(id), name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  }
}
async function make(change: Partial<NewInstance> = {}, files: Record<string, string> = FILES) {
  const { id } = await createInstance({ ...setup, ...change });
  await put(id, files);
  return id;
}

describe('instance hash', () => {
  it('stays what it was in earlier versions', async () => {
    // If this fails, hashes people have noted down no longer match. Raise RECIPE when that is on purpose.
    expect(await hash(await make())).toBe('f90fa33bd64bbe85c5ef8f273fc06f4d01446f195bc2a522940a68d3c3ac0fa5');
  });

  it('is the same for the same setup, whatever the instance and its files are called', async () => {
    const id = await make();
    const other = await make({ name: 'Other', scene: 'snow', ram: 8 }, {});
    await cp(gameDir(id), gameDir(other), { recursive: true });
    await rename(join(gameDir(other), 'mods/sodium.jar'), join(gameDir(other), 'mods/a (1).jar'));
    await rename(join(gameDir(other), 'resourcepacks/Mine'), join(gameDir(other), 'resourcepacks/Yours'));
    expect(await hash(other)).toBe(await hash(id));
    expect(await hash((await duplicateInstance(id, false)).id)).toBe(await hash(id));
  });

  it('changes with the version, the loader and every file that is switched on', async () => {
    const all = [
      await make(),
      await make({ mc: '1.21.5' }),
      await make({ loader: 'neoforge' }),
      await make({ loaderVersion: '0.16.10' }),
      await make({}, {}),
      ...(await Promise.all(Object.keys(FILES).map((name) => make({}, { ...FILES, [name]: 'changed' })))),
      await make({}, { ...FILES, 'mods/new.jar': 'new' }),
      await make({}, { ...FILES, 'resourcepacks/Mine/assets/dirt.png': 'stone' }),
    ];
    expect(new Set(await Promise.all(all.map(hash))).size).toBe(all.length);
  });

  it('tells a pack from a shader with the same contents', async () => {
    expect(await hash(await make({}, { 'resourcepacks/a.zip': 'x' }))).not.toBe(await hash(await make({}, { 'shaderpacks/a.zip': 'x' })));
  });

  it('leaves out what is switched off, and comes back with it', async () => {
    const id = await make();
    const before = await hash(id);
    await toggleContent(id, 'mod', 'sodium.jar', false);
    const { 'mods/sodium.jar': _sodium, ...rest } = FILES;
    expect(await hash(id)).toBe(await hash(await make({}, rest)));
    await toggleContent(id, 'mod', 'sodium.jar', true);
    expect(await hash(id)).toBe(before);
  });

  it('does not change by playing or by looking into a folder', async () => {
    const id = await make();
    const before = await hash(id);
    await put(id, {
      'saves/Home/level.dat': 'world', 'config/sodium.json': '{}', 'options.txt': 'fov:1', 'logs/latest.log': 'log',
      'shaderpacks/complementary.zip.txt': 'SHADOWS=1', 'resourcepacks/Mine/.DS_Store': 'finder',
    });
    await patchInstance(id, { playtime: 60, lastPlayed: 5, ram: 12, jvmArgs: '-Xss4m' });
    expect(await hash(id)).toBe(before);
  });

  it('waits for the loader version', async () => {
    const id = await make({ loaderVersion: undefined });
    expect(await hash(id)).toBeNull();
    await patchInstance(id, { loaderVersion: setup.loaderVersion });
    expect(await hash(id)).toBe(await hash(await make()));
  });

  it('counts only resource packs without a loader', async () => {
    const vanilla = { loader: 'vanilla', loaderVersion: undefined } as const;
    const packs = Object.fromEntries(Object.entries(FILES).filter(([name]) => name.startsWith('resourcepacks/')));
    const id = await make(vanilla);
    expect(await hash(id)).toMatch(/^[0-9a-f]{64}$/);
    expect(await hash(id)).toBe(await hash(await make(vanilla, packs)));
    expect(await hash(id)).not.toBe(await hash(await make(vanilla, {})));
  });
});
