import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { cp, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Instance, InstancePatch, NewInstance, Screenshot, World, WorldList } from '@shared/types';
import { sortInstances } from '@shared/sort';
import { copyName, LOADERS, SCENES } from '@shared/types';
import { exists, plainName, readJson, writeJson } from './files';
import { asMap, parseNbt } from './nbt';
import { paths } from './paths';

let all = new Map<string, Instance>();
let changed: () => void = () => {};

export const onInstancesChanged = (listener: () => void) => void (changed = listener);

export const folder = (id: string) => join(paths.instances, plainName(id));
export const detailsFile = (id: string) => join(folder(id), 'instance.json');
export const gameDir = (id: string) => join(folder(id), 'game');
export const contentFile = (id: string) => join(folder(id), 'content.json');

export async function loadInstances(): Promise<void> {
  all = new Map();
  for (const name of await readdir(paths.instances).catch(() => [])) {
    const saved = await readJson<Instance>(join(paths.instances, name, 'instance.json'));
    if (!saved?.name || !saved.mc || !LOADERS.includes(saved.loader)) continue;
    // The folder name is the id, so a folder copied by hand becomes its own instance.
    all.set(name, { ...saved, gameArgs: saved.gameArgs ?? '', id: name, scene: SCENES.includes(saved.scene) ? saved.scene : 'meadow' });
  }
  changed();
}

/** Most recently played first, then newest first. */
export const listInstances = (): Instance[] => sortInstances([...all.values()], 'played');

export function getInstance(id: string): Instance {
  const instance = all.get(id);
  if (!instance) throw new Error('That instance no longer exists.');
  return instance;
}

/** The latest save of each instance. They wait for each other, or an older one could be the last to finish. */
const saves = new Map<string, Promise<void>>();

export async function saveInstance(instance: Instance): Promise<void> {
  const { id } = instance;
  all.set(id, instance);
  const save = (saves.get(id) ?? Promise.resolve()).catch(() => {}).then(() => writeJson(detailsFile(id), instance));
  saves.set(id, save);
  await save;
  changed();
}

export async function patchInstance(id: string, patch: Partial<Instance>): Promise<Instance> {
  const next = { ...getInstance(id), ...patch, id };
  await saveInstance(next);
  return next;
}

/** Keeps only what the window may change, and only sensible values. */
export function cleanPatch(patch: InstancePatch): InstancePatch {
  const out: InstancePatch = {};
  if (typeof patch.name === 'string' && patch.name.trim()) out.name = patch.name.trim().slice(0, 60);
  if (patch.scene && SCENES.includes(patch.scene)) out.scene = patch.scene;
  if (Number.isFinite(patch.ram)) out.ram = Math.min(64, Math.max(1, Math.round(patch.ram!)));
  if (typeof patch.java === 'string') out.java = patch.java;
  if (patch.window && /^(default|fullscreen|\d{3,5}x\d{3,5})$/.test(patch.window)) out.window = patch.window;
  if (typeof patch.jvmArgs === 'string') out.jvmArgs = patch.jvmArgs.trim();
  if (typeof patch.gameArgs === 'string') out.gameArgs = patch.gameArgs.trim();
  if (typeof patch.pinned === 'boolean') out.pinned = patch.pinned;
  return out;
}

export function newId(name: string, kind = 'instance'): string {
  const slug = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  return `${slug || kind}-${randomBytes(3).toString('hex')}`;
}

export async function createInstance(
  input: NewInstance,
  extra: Partial<Instance> = {},
): Promise<Instance> {
  if (!input.mc || !LOADERS.includes(input.loader)) throw new Error('Pick a Minecraft version and a mod loader.');
  const name = input.name.trim().slice(0, 60) || `Minecraft ${input.mc}`;
  const instance: Instance = {
    java: 'auto',
    window: 'default',
    jvmArgs: '',
    gameArgs: '',
    playtime: 0,
    ...extra,
    ...cleanPatch({ ram: input.ram }),
    id: newId(name),
    name,
    scene: SCENES.includes(input.scene) ? input.scene : 'meadow',
    mc: input.mc,
    loader: input.loader,
    loaderVersion: input.loaderVersion,
    ram: Math.min(64, Math.max(1, Math.round(input.ram) || 4)),
    created: Date.now(),
  };
  await mkdir(gameDir(instance.id), { recursive: true });
  await saveInstance(instance);
  return instance;
}

export async function duplicateInstance(id: string, worlds: boolean): Promise<Instance> {
  const { lastPlayed: _played, lastOpened: _opened, lastWorld: _world, pinned: _pinned, ...source } = getInstance(id);
  const copy = await createInstance({ ...source, name: copyName(source.name) }, { ...source, playtime: 0 });
  const saves = join(gameDir(id), 'saves');
  try {
    await cp(gameDir(id), gameDir(copy.id), { recursive: true, mode: constants.COPYFILE_FICLONE, filter: (from) => worlds || from !== saves });
    const content = await readJson(contentFile(id));
    if (content) await writeJson(contentFile(copy.id), content);
  } catch (error) {
    await deleteInstance(copy.id);
    throw error;
  }
  return copy;
}

export async function deleteInstance(id: string): Promise<void> {
  const instance = all.get(id);
  // Gone from here first, so nothing saves it again while its folder is being deleted.
  all.delete(id);
  try {
    await saves.get(id)?.catch(() => {});
    await rm(folder(id), { recursive: true, force: true, maxRetries: 3 });
    saves.delete(id);
  } catch (error) {
    if (instance) all.set(id, instance);
    throw error;
  }
  changed();
}

const MODES = ['Survival', 'Creative', 'Adventure', 'Spectator'] as const;
export const backups = (id: string) => join(folder(id), 'backups');

async function lastBackup(id: string, world: string): Promise<number | undefined> {
  const names = await readdir(join(backups(id), world)).catch(() => []);
  const times = await Promise.all(names.map((n) => stat(join(backups(id), world, n)).then((s) => s.birthtimeMs || s.mtimeMs, () => 0)));
  return times.length ? Math.max(...times) : undefined;
}

export async function listWorlds(id: string): Promise<Omit<WorldList, 'quickPlay'>> {
  const saves = join(gameDir(id), 'saves');
  const found = await readdir(saves, { withFileTypes: true }).catch(() => []);
  const worlds = await Promise.all(
    found.filter((f) => f.isDirectory()).map(async ({ name }): Promise<World | undefined> => {
      const file = join(saves, name, 'level.dat');
      const info = await stat(file).catch(() => undefined);
      if (!info) return undefined;
      const world: World = { id: name, name, kind: 'Survival', lastPlayed: info.mtimeMs, lastBackup: await lastBackup(id, name) };
      try {
        const data = asMap(parseNbt(await readFile(file)).Data);
        if (typeof data.LevelName === 'string' && data.LevelName) world.name = data.LevelName;
        const mode = typeof data.GameType === 'number' ? data.GameType : asMap(data.game_type).id;
        if (typeof mode === 'number') world.kind = MODES[mode] ?? 'Survival';
        if (data.hardcore === 1 || asMap(data.difficulty_settings).hardcore === 1) world.kind = 'Hardcore';
        if (typeof data.LastPlayed === 'number' && data.LastPlayed > 0) world.lastPlayed = data.LastPlayed;
      } catch {
        // A world with an unreadable level.dat is still listed under its folder name.
      }
      return world;
    }),
  );
  let servers: World[] = [];
  try {
    const list = parseNbt(await readFile(join(gameDir(id), 'servers.dat'))).servers;
    servers = (Array.isArray(list) ? list : []).map(asMap).flatMap((s) =>
      typeof s.ip === 'string' && s.ip && !s.hidden
        ? [{ id: s.ip, name: typeof s.name === 'string' && s.name ? s.name : s.ip, kind: 'Server' as const }]
        : [],
    );
  } catch {
    // No server list yet.
  }
  return {
    worlds: worlds.filter((w) => w !== undefined).sort((a, b) => (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0)),
    servers,
  };
}

/** Copies a world. On APFS and Btrfs the copy shares its data, so it is instant and takes no space. */
export async function backupWorld(id: string, world: string): Promise<string> {
  const from = join(gameDir(id), 'saves', plainName(world));
  if (!(await exists(from))) throw new Error('That world is gone.');
  const stamp = new Date().toISOString().slice(0, 19).replaceAll(':', '-');
  const to = join(backups(id), plainName(world), stamp);
  await cp(from, to, { recursive: true, mode: constants.COPYFILE_FICLONE });
  return to;
}

export async function listScreenshots(id: string): Promise<Screenshot[]> {
  const dir = join(gameDir(id), 'screenshots');
  const names = (await readdir(dir).catch(() => [])).filter((n) => /\.(png|jpe?g)$/i.test(n));
  const shots = await Promise.all(
    names.map(async (file) => ({
      file,
      taken: (await stat(join(dir, file)).catch(() => ({ mtimeMs: 0 }))).mtimeMs,
      url: `xl://shots/${encodeURIComponent(id)}/${encodeURIComponent(file)}`,
    })),
  );
  return shots.sort((a, b) => b.taken - a.taken);
}
