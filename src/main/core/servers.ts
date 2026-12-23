import { constants } from 'node:fs';
import { cp, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { sortItems } from '@shared/sort';
import type { NewServer, Server, ServerOptions, ServerPatch, WorldDetails } from '@shared/types';
import { DEFAULT_PORT, SCENES, SERVER_LOADERS } from '@shared/types';
import { exists, joinInside, plainName, readJson, writeFileSafe, writeJson } from './files';
import { gameDir, getInstance, newId } from './instances';
import { fullLoaderVersion } from './loaders';
import { paths } from './paths';
import { readOptions, readProperties, unpackServerPack, writeOptions, writeProperties } from './server-files';
import { worldDetails, type SavedWorld } from './worlds';
import { openZip } from './zip';

let all = new Map<string, Server>();
let changed: () => void = () => {};

export const onServersChanged = (listener: () => void) => void (changed = listener);

export const serverFolder = (id: string) => join(paths.servers, plainName(id));
const detailsFile = (id: string) => join(serverFolder(id), 'server.json');
/** Where the server itself runs. */
export const serverDir = (id: string) => join(serverFolder(id), 'server');
/** How its Forge starts, once that is installed. */
export const forgeFile = (id: string) => join(serverFolder(id), 'forge.json');
const propertiesFile = (id: string) => join(serverDir(id), 'server.properties');

export async function loadServers(): Promise<void> {
  all = new Map();
  for (const name of await readdir(paths.servers).catch(() => [])) {
    const saved = await readJson<Server>(join(paths.servers, name, 'server.json'));
    if (!saved?.name || !saved.mc || !SERVER_LOADERS.includes(saved.loader)) continue;
    all.set(name, { ...saved, id: name, scene: SCENES.includes(saved.scene) ? saved.scene : 'meadow' });
  }
  changed();
}

/** The last started first. One that never was goes where it was created. */
export const listServers = (): Server[] => sortItems([...all.values()], 'played');

export function getServer(id: string): Server {
  const server = all.get(id);
  if (!server) throw new Error('That server no longer exists.');
  return server;
}

/** Saves wait for each other, or an older one could be the last to finish. */
const saves = new Map<string, Promise<void>>();

async function saveServer(server: Server): Promise<void> {
  const { id } = server;
  all.set(id, server);
  const save = (saves.get(id) ?? Promise.resolve()).catch(() => {}).then(() => writeJson(detailsFile(id), server));
  saves.set(id, save);
  await save;
  changed();
}

export async function patchServer(id: string, patch: Partial<Server>): Promise<Server> {
  const next = { ...getServer(id), ...patch, id };
  await saveServer(next);
  return next;
}

const memory = (gb: number) => Math.min(64, Math.max(1, Math.round(gb) || 4));

/** Keeps only what the window may change, and only sensible values. */
export function cleanServerPatch(patch: ServerPatch): ServerPatch {
  const out: ServerPatch = {};
  if (typeof patch.name === 'string' && patch.name.trim()) out.name = patch.name.trim().slice(0, 60);
  if (patch.scene && SCENES.includes(patch.scene)) out.scene = patch.scene;
  if (Number.isFinite(patch.ram)) out.ram = memory(patch.ram!);
  return out;
}

const properties = (id: string) => readFile(propertiesFile(id), 'utf8').catch(() => '');

export const serverOptions = async (id: string): Promise<ServerOptions> => readOptions(await properties(getServer(id).id));

export async function setServerOptions(id: string, patch: Partial<ServerOptions>): Promise<ServerOptions> {
  const text = writeOptions(await properties(getServer(id).id), patch);
  await writeFileSafe(propertiesFile(id), text);
  return readOptions(text);
}

/** The one world a server has. Its folder is only there after the first start. */
export async function serverWorld(id: string): Promise<SavedWorld> {
  const home = serverDir(getServer(id).id);
  const name = readProperties(await properties(id)).get('level-name') || 'world';
  try {
    return { folder: joinInside(home, name), home };
  } catch {
    throw new Error('This server keeps its world outside its own folder, so its details can\'t be shown.');
  }
}

/** Null while there is nothing to read: before the first start, and in a new world that a running server hasn't saved yet. */
export async function serverWorldDetails(id: string, on: boolean): Promise<WorldDetails | null> {
  const world = await serverWorld(id);
  if (!(await exists(on ? join(world.folder, 'level.dat') : world.folder))) return null;
  const details = await worldDetails(world);
  // Before 1.8 a world didn't have a difficulty of its own.
  return { ...details, difficulty: details.difficulty ?? (await serverOptions(id)).difficulty };
}

/** The first port from the usual one on that no other server here has. */
async function freePort(): Promise<number> {
  const taken = new Set((await Promise.all([...all.keys()].map(serverOptions))).map((o) => o.port));
  let port = DEFAULT_PORT;
  while (taken.has(port)) port++;
  return port;
}

export async function createServer(input: NewServer): Promise<Server> {
  if (!input.mc || !SERVER_LOADERS.includes(input.loader)) throw new Error('Pick a Minecraft version and a mod loader.');
  if (input.eula !== true) throw new Error("A server needs you to agree to Mojang's EULA first.");
  const name = input.name.trim().slice(0, 60) || `Minecraft ${input.mc} server`;
  const id = newId(name, 'server');
  const dir = serverDir(id);
  const port = await freePort();
  try {
    await mkdir(dir, { recursive: true });
    if (input.pack) {
      const zip = await openZip(input.pack);
      try {
        await unpackServerPack(zip, dir);
      } finally {
        zip.close();
      }
    }
    let text = await properties(id);
    // A pack can come with a port of its own, which another server here can have as well.
    if (!input.pack || readOptions(text).port === DEFAULT_PORT) text = writeOptions(text, { port });
    if (input.world) {
      const from = join(gameDir(getInstance(input.world.instanceId).id), 'saves', plainName(input.world.world));
      if (!(await exists(from))) throw new Error('That world is gone.');
      await rm(join(dir, 'world'), { recursive: true, force: true });
      await cp(from, join(dir, 'world'), { recursive: true, mode: constants.COPYFILE_FICLONE });
      text = writeProperties(text, { 'level-name': 'world' });
    }
    await writeFileSafe(propertiesFile(id), text);
    await writeFileSafe(join(dir, 'eula.txt'), 'eula=true\n');
    const server: Server = {
      id, name,
      scene: SCENES.includes(input.scene) ? input.scene : 'meadow',
      mc: input.mc,
      loader: input.loader,
      loaderVersion: input.loaderVersion && (await fullLoaderVersion(input.loader, input.mc, input.loaderVersion)),
      ram: memory(input.ram),
      created: Date.now(),
    };
    await saveServer(server);
    return server;
  } catch (error) {
    all.delete(id);
    await rm(serverFolder(id), { recursive: true, force: true });
    throw error;
  }
}

export async function deleteServer(id: string): Promise<void> {
  const server = getServer(id);
  // Gone from here first, so nothing saves it again while its folder is being deleted.
  all.delete(id);
  try {
    await saves.get(id)?.catch(() => {});
    await rm(serverFolder(id), { recursive: true, force: true, maxRetries: 3 });
    saves.delete(id);
  } catch (error) {
    all.set(id, server);
    throw error;
  }
  changed();
}
