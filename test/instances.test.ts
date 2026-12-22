import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exists } from '../src/main/core/files';
import { cleanPatch, createInstance, deleteInstance, detailsFile, duplicateInstance, folder, gameDir, getInstance, loadInstances, patchInstance } from '../src/main/core/instances';
import { setRoot } from '../src/main/core/paths';

const setup = { name: 'Petal Creek', scene: 'cherry', mc: '1.21.4', loader: 'fabric', ram: 4 } as const;
const saved = async (id: string) => JSON.parse(await readFile(detailsFile(id), 'utf8')) as object;
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'xl-instances-'));
  await setRoot(dir);
  await loadInstances();
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe('saving instances', () => {
  it('ends with the latest change when several are saved at once', async () => {
    const { id } = await createInstance(setup);
    await Promise.all(Array.from({ length: 50 }, (_, n) => patchInstance(id, { lastOpened: n })));
    expect(await saved(id)).toMatchObject({ name: 'Petal Creek', lastOpened: 49 });
    await loadInstances();
    expect(getInstance(id).lastOpened).toBe(49);
  });

  it('does not take the times over to a copy', async () => {
    const { id } = await createInstance(setup);
    await patchInstance(id, { lastPlayed: 5, lastOpened: 6 });
    const copy = await saved((await duplicateInstance(id, true)).id);
    expect(copy).not.toHaveProperty('lastPlayed');
    expect(copy).not.toHaveProperty('lastOpened');
  });

  it('keeps a pin when it is loaded again, and does not take it over to a copy', async () => {
    const { id } = await createInstance(setup);
    await patchInstance(id, cleanPatch({ pinned: true }));
    await loadInstances();
    expect(getInstance(id).pinned).toBe(true);
    expect(await saved((await duplicateInstance(id, false)).id)).not.toHaveProperty('pinned');
    await patchInstance(id, cleanPatch({ pinned: false }));
    expect(getInstance(id).pinned).toBe(false);
  });

  it('copies the worlds only when asked to', async () => {
    const { id } = await createInstance(setup);
    for (const path of ['saves/Home', 'mods', 'config/saves']) await mkdir(join(gameDir(id), path), { recursive: true });
    for (const file of ['saves/Home/level.dat', 'mods/sodium.jar', 'config/saves/kept.json']) await writeFile(join(gameDir(id), file), 'x');
    const without = gameDir((await duplicateInstance(id, false)).id);
    const all = gameDir((await duplicateInstance(id, true)).id);
    expect(await exists(join(without, 'saves'))).toBe(false);
    expect(await exists(join(all, 'saves/Home/level.dat'))).toBe(true);
    for (const copy of [without, all]) {
      expect(await exists(join(copy, 'mods/sodium.jar'))).toBe(true);
      expect(await exists(join(copy, 'config/saves/kept.json'))).toBe(true);
    }
    expect(await exists(join(gameDir(id), 'saves/Home/level.dat'))).toBe(true);
  });

  it('gives a copy another name, also when there is no room to add to it', async () => {
    const short = await createInstance(setup);
    expect((await duplicateInstance(short.id, false)).name).toBe('Petal Creek copy');
    const long = await createInstance({ ...setup, name: 'x'.repeat(60) });
    expect((await duplicateInstance(long.id, false)).name).toBe(`${'x'.repeat(55)} copy`);
  });

  it('does not bring an instance back that is being deleted', async () => {
    const { id } = await createInstance(setup);
    const early = patchInstance(id, { lastOpened: 1 });
    const gone = deleteInstance(id);
    await expect(patchInstance(id, { lastOpened: 2 })).rejects.toThrow('no longer exists');
    await Promise.all([early, gone]);
    expect(await exists(folder(id))).toBe(false);
  });
});
