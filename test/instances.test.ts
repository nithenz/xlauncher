import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exists } from '../src/main/core/files';
import { createInstance, deleteInstance, detailsFile, duplicateInstance, folder, getInstance, loadInstances, patchInstance } from '../src/main/core/instances';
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
    const copy = await saved((await duplicateInstance(id)).id);
    expect(copy).not.toHaveProperty('lastPlayed');
    expect(copy).not.toHaveProperty('lastOpened');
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
