import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The person who cancels every dialog. What matters here is whether one was shown at all. */
const dialog = vi.hoisted(() => ({
  showMessageBox: vi.fn(async () => ({ response: 1 })),
  showOpenDialog: vi.fn(async () => ({ filePaths: [] as string[] })),
  showSaveDialog: vi.fn(async () => ({ filePath: '' })),
}));
const data = vi.hoisted(() => ({ dir: '' }));
vi.mock('electron', () => ({
  app: { getPath: () => data.dir, getVersion: () => '0.0.0', isPackaged: false },
  dialog,
  clipboard: {},
  shell: {},
  nativeImage: {},
}));

const { Service } = await import('../src/main/service');
const { exists } = await import('../src/main/core/files');
const { gameDir, listInstances } = await import('../src/main/core/instances');
const { paths } = await import('../src/main/core/paths');

const vault = { available: () => false, lock: (text: string) => text, unlock: (text: string) => text };
const dialogs = () => dialog.showMessageBox.mock.calls.length + dialog.showOpenDialog.mock.calls.length + dialog.showSaveDialog.mock.calls.length;
const setup = { name: 'Petal Creek', scene: 'cherry', mc: '1.21.4', loader: 'vanilla', ram: 4 } as const;

let service: InstanceType<typeof Service>;
let outside: string;

beforeEach(async () => {
  data.dir = await mkdtemp(join(tmpdir(), 'xl-service-'));
  outside = await mkdtemp(join(tmpdir(), 'xl-outside-'));
  vi.clearAllMocks();
  service = new Service(() => {}, () => undefined, () => {}, () => {}, '', vault);
  await service.start();
});
afterEach(async () => {
  await service.dispose();
  await rm(data.dir, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe('a program', () => {
  it('is never shown a dialog, and is told when a path is missing', async () => {
    const { id } = await service.program.createInstance(setup);
    for (const call of [
      () => service.program.exportPack(id),
      () => service.program.importPack(),
      () => service.program.chooseGameDir(),
      () => service.program.addRuntime(),
      () => service.program.addLocalContent(id, 'mod'),
      () => service.program.addLocalContent(id, 'mod', []),
    ]) await expect(call()).rejects.toThrow('That needs a path.');
    expect(dialogs()).toBe(0);
  });

  it('has to give full paths, because a relative one would start in the launcher\'s folder', async () => {
    const { id } = await service.program.createInstance(setup);
    await expect(service.program.exportPack(id, 'out.mrpack')).rejects.toThrow("out.mrpack isn't a full path.");
    await expect(service.program.importPack('./cozy.mrpack')).rejects.toThrow("isn't a full path.");
    await expect(service.program.addLocalContent(id, 'mod', [join(outside, 'a.jar'), 'b.jar'])).rejects.toThrow("b.jar isn't a full path.");
    await expect(service.program.chooseGameDir('games')).rejects.toThrow("isn't a full path.");
    await expect(service.program.addRuntime(7 as never)).rejects.toThrow("isn't a full path.");
    expect(dialogs()).toBe(0);
  });

  it('exports to the file it names', async () => {
    const { id } = await service.program.createInstance(setup);
    const file = join(outside, 'petal.mrpack');
    expect(await service.program.exportPack(id, file)).toBe(file);
    expect(await exists(file)).toBe(true);
    expect(dialogs()).toBe(0);
  });

  it('adds the files it names, when they are of the right kind', async () => {
    const { id } = await service.program.createInstance({ ...setup, loader: 'fabric' });
    const [jar, text] = [join(outside, 'sodium.jar'), join(outside, 'notes.txt')];
    await Promise.all([writeFile(jar, 'jar'), writeFile(text, 'text')]);
    await expect(service.program.addLocalContent(id, 'mod', [jar, text])).rejects.toThrow("notes.txt isn't a .jar file.");
    await expect(service.program.addLocalContent(id, 'shader', [jar])).rejects.toThrow("sodium.jar isn't a .zip file.");
    expect(await exists(join(gameDir(id), 'mods'))).toBe(false);
    expect(await service.program.addLocalContent(id, 'mod', [jar])).toBe(1);
    expect(await readdir(join(gameDir(id), 'mods'))).toEqual(['sodium.jar']);
  });

  it('moves the game folder to the one it names', async () => {
    const empty = join(outside, 'games');
    await mkdir(empty);
    await service.program.chooseGameDir(empty);
    expect(paths.root).toBe(empty);
    expect(dialogs()).toBe(0);
  });

  it('deletes without anyone being asked', async () => {
    const { id } = await service.program.createInstance(setup);
    expect(await service.program.deleteInstance(id)).toBe(true);
    expect(listInstances()).toEqual([]);
    expect(dialogs()).toBe(0);
  });
});

describe('the window', () => {
  it('asks before it deletes, and leaves it when the answer is no', async () => {
    const { id } = await service.api.createInstance(setup);
    expect(await service.api.deleteInstance(id)).toBe(false);
    expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
    expect(listInstances()).toHaveLength(1);
  });

  it('gets a file dialog even when it names a path, so it can only reach what the person picked', async () => {
    const { id } = await service.api.createInstance({ ...setup, loader: 'fabric' });
    const jar = join(outside, 'sodium.jar');
    await writeFile(jar, 'jar');
    const before = paths.root;

    expect(await service.api.exportPack(id, join(outside, 'petal.mrpack'))).toBeNull();
    expect(dialog.showSaveDialog).toHaveBeenCalledTimes(1);
    expect(await service.api.addLocalContent(id, 'mod', [jar])).toBe(0);
    expect(await service.api.addRuntime(outside)).toBeNull();
    await service.api.chooseGameDir(outside);
    expect(dialog.showOpenDialog).toHaveBeenCalledTimes(3);

    expect(await readdir(outside)).toEqual(['sodium.jar']);
    expect(await exists(join(gameDir(id), 'mods', 'sodium.jar'))).toBe(false);
    expect(paths.root).toBe(before);
  });
});

describe('settings', () => {
  it('keep what fits and drop what the window could not show', async () => {
    await service.program.setSettings({ compact: true, theme: 'purple', ram: 900, window: '10x10', mode: 'advanced', toString: 'x' } as never);
    const { settings } = service;
    expect(settings).toMatchObject({ compact: true, theme: 'dark', window: 'default', mode: 'advanced' });
    expect(settings.ram).toBeLessThanOrEqual(64);
    expect(Object.hasOwn(settings, 'toString')).toBe(false);
  });
});
