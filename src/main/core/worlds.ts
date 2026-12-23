import { open, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DimensionChunks, WorldDetails, WorldMod, WorldPlayer, WorldSpot, WorldVisitor } from '@shared/types';
import { eachLimit, exists, folderSize, plainName, readJson } from './files';
import { fetchCached } from './http';
import { gameDir, listInstances } from './instances';
import { asMap, parseNbt, type Nbt, type NbtMap } from './nbt';
import { filesIn, logsIn, offlineNames } from './offline-names';

export interface SavedWorld {
  folder: string;
  /** Where the game or the server that has it runs. Its logs and the names it saw are there. */
  home: string;
}

export const instanceWorld = (id: string, world: string): SavedWorld => ({ folder: join(gameDir(id), 'saves', plainName(world)), home: gameDir(id) });

export const worldSize = ({ folder }: SavedWorld): Promise<number> => folderSize(folder);

/** A region file starts with 1,024 places for chunks, four bytes each. A place that is all zero has no chunk. */
const REGION_TABLE = 4096;

async function chunksIn(region: string): Promise<number> {
  const files = (await readdir(region).catch(() => [])).filter((name) => name.endsWith('.mca'));
  let count = 0;
  await eachLimit(files, 16, async (name) => {
    const file = await open(join(region, name)).catch(() => undefined);
    if (!file) return;
    try {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(REGION_TABLE), 0, REGION_TABLE, 0);
      for (let at = 0; at + 4 <= bytesRead; at += 4) if (buffer.readUInt32BE(at)) count++;
    } finally {
      await file.close();
    }
  });
  return count;
}

const foldersIn = async (dir: string) => (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => e.name);

/** Dimensions can sit deeper than one folder, such as "mod:moons/first". */
async function dimensionsIn(dir: string, name: string): Promise<[name: string, region: string][]> {
  const inside = await foldersIn(dir);
  const deeper = inside.includes('region') ? [] : await Promise.all(inside.map((f) => dimensionsIn(join(dir, f), `${name}/${f}`)));
  return [...(inside.includes('region') ? [[name, join(dir, 'region')] as [string, string]] : []), ...deeper.flat()];
}

export async function worldChunks({ folder }: SavedWorld): Promise<DimensionChunks[]> {
  const top = await foldersIn(folder);
  // Up to 1.21.11 the game's own dimensions had folders of their own. Mods used the same way until 1.16.
  const places: [name: string, region: string][] = [
    ['minecraft:overworld', join(folder, 'region')],
    ...top.filter((name) => /^DIM-?\d+$/.test(name)).map((name): [string, string] => [DIMENSIONS[name.slice(3)] ?? name, join(folder, name, 'region')]),
  ];
  for (const space of await foldersIn(join(folder, 'dimensions'))) {
    for (const name of await foldersIn(join(folder, 'dimensions', space))) {
      places.push(...(await dimensionsIn(join(folder, 'dimensions', space, name), `${space}:${name}`)));
    }
  }
  const counts = new Map<string, number>();
  for (const [name, region] of places) counts.set(name, (counts.get(name) ?? 0) + (await chunksIn(region)));
  return [...counts].map(([dimension, count]) => ({ dimension, count })).filter((d) => d.count).sort((a, b) => b.count - a.count);
}

const DIFFICULTIES = ['peaceful', 'easy', 'normal', 'hard'];
const TICKS = 20;
/** Before 1.16 a dimension was a number. */
const DIMENSIONS: Record<string, string> = { '-1': 'minecraft:the_nether', 0: 'minecraft:overworld', 1: 'minecraft:the_end' };
/** What Forge lists next to the mods: the game and parts of itself. */
const NOT_MODS = ['minecraft', 'mcp', 'FML'];

const readNbt = async (...path: string[]): Promise<NbtMap | undefined> => {
  try {
    return parseNbt(await readFile(join(...path)));
  } catch {
    return undefined;
  }
};
const number = (value: Nbt | undefined) => (typeof value === 'number' || typeof value === 'bigint' ? Number(value) : undefined);
const texts = (value: Nbt | undefined) => (Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []);
const maps = (value: Nbt | undefined) => (Array.isArray(value) ? value.map(asMap) : []);

function spot([x, y, z]: (number | undefined)[], dimension: Nbt | undefined): WorldSpot | undefined {
  if (x === undefined || y === undefined || z === undefined) return undefined;
  const name = typeof dimension === 'string' ? dimension : DIMENSIONS[String(dimension ?? 0)];
  return { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z), dimension: name ?? String(dimension) };
}

function spawnOf(data: NbtMap): WorldSpot | undefined {
  const spawn = asMap(data.spawn);
  if (Buffer.isBuffer(spawn.pos) && spawn.pos.length === 12) {
    return spot([0, 4, 8].map((at) => (spawn.pos as Buffer).readInt32BE(at)), spawn.dimension);
  }
  return spot([number(data.SpawnX), number(data.SpawnY), number(data.SpawnZ)], undefined);
}

/** Stored as one value since 1.16, as two halves before. */
function uuidOf(whole: Nbt | undefined, player: NbtMap): string | undefined {
  const { UUIDMost: most, UUIDLeast: least } = player;
  const half = (value: Nbt) => BigInt.asUintN(64, BigInt(value as number | bigint)).toString(16).padStart(16, '0');
  const hex = Buffer.isBuffer(whole) ? whole.toString('hex')
    : number(most) !== undefined && number(least) !== undefined ? half(most!) + half(least!) : '';
  return hex.length === 32 ? hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-') : undefined;
}

type Stats = Record<string, unknown> & { stats?: Record<string, Record<string, number> | undefined> };

async function statsOf(statsIn: string, player: string): Promise<Pick<WorldPlayer, 'played' | 'deaths'>> {
  const saved = await readJson<Stats>(join(statsIn, `${player}.json`));
  // Up to 1.12 the names had no groups.
  const stat = (...names: string[]) => {
    for (const name of names) {
      const value = saved && (saved.stats?.['minecraft:custom']?.[`minecraft:${name}`] ?? saved[`stat.${name}`]);
      if (typeof value === 'number') return value;
    }
    return undefined;
  };
  const ticks = stat('play_time', 'play_one_minute', 'playOneMinute');
  return {
    played: ticks === undefined ? undefined : ticks / TICKS,
    // Minecraft writes it down from the first one on.
    deaths: saved ? stat('deaths') ?? 0 : undefined,
  };
}

/** The person whose own world this is. A world from a server has nobody like that. */
async function ownerOf(data: NbtMap, uuid: string | undefined, playersIn: string, statsIn: string): Promise<WorldPlayer | undefined> {
  const inLevel = asMap(data.Player);
  const player = Object.keys(inLevel).length ? inLevel : uuid && (await readNbt(playersIn, `${uuid}.dat`));
  if (!player) return undefined;
  return {
    position: spot(Array.isArray(player.Pos) ? player.Pos.map(number) : [], player.Dimension),
    level: number(player.XpLevel),
    ...(uuid && (await statsOf(statsIn, uuid))),
  };
}

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

/** Everyone the world keeps a file for. The game itself remembers the names of who it saw lately. */
async function visitorsOf(home: string, owner: string | undefined, playersIn: string, statsIn: string): Promise<WorldVisitor[]> {
  const [files, seen] = await Promise.all([
    readdir(playersIn).catch(() => []),
    readJson<{ uuid?: string; name?: string }[]>(join(home, 'usercache.json')),
  ]);
  const names = new Map((Array.isArray(seen) ? seen : []).map((p) => [p?.uuid, p?.name]));
  const ids = new Set(files.filter((file) => file.endsWith('.dat')).map((file) => file.slice(0, -4)));
  if (owner) ids.add(owner);
  const visitors: WorldVisitor[] = [];
  await eachLimit([...ids], 16, async (player) => {
    const name = UUID.test(player) ? names.get(player) : player;
    visitors.push({ id: player, name: typeof name === 'string' ? name : undefined, played: (await statsOf(statsIn, player)).played });
  });
  return visitors.sort((a, b) => (b.played ?? 0) - (a.played ?? 0) || a.id.localeCompare(b.id));
}

/** Asks Mojang, like the game does. Names rarely change, so an answer is kept for a week. */
async function accountNames(ids: string[]): Promise<Record<string, string>> {
  const names: Record<string, string> = {};
  await eachLimit(ids, 8, async (id) => {
    const plain = id.replaceAll('-', '').toLowerCase();
    const url = `https://sessionserver.mojang.com/session/minecraft/profile/${plain}`;
    // Without an answer the UUID stays, which is no reason to keep trying.
    const profile = await fetchCached<{ name?: string }>(`player-${plain}`, url, 7 * 86_400_000, { tries: 1, timeout: 5000 }).catch(() => undefined);
    if (typeof profile?.name === 'string') names[id] = profile.name;
  });
  return names;
}

/** Forge and NeoForge write down every mod of the last session. Fabric did so until 1.20.1, only for mods that add content, but never forgets one. */
async function modsOf(root: NbtMap, folder: string): Promise<WorldMod[]> {
  const fml = asMap(root.fml ?? root.FML);
  const listed = maps(fml.LoadingModList ?? fml.ModList).flatMap(({ ModId: id, ModVersion: version }) =>
    typeof id === 'string' && !NOT_MODS.includes(id) ? [{ id, version: typeof version === 'string' && version ? version : undefined }] : []);
  if (listed.length) return listed.sort((a, b) => a.id.localeCompare(b.id));
  const saved = (await readNbt(folder, 'data', 'fabricRegistry.dat')) ?? {};
  const names = Object.values(asMap(saved.registries ?? saved)).flatMap((registry) => Object.keys(asMap(registry)).map((name) => name.split(':')[0]!));
  return [...new Set(names)].filter((name) => name !== 'minecraft').sort().map((id) => ({ id }));
}

/** Reads what a save says about itself, in the layout of any version. */
export async function worldDetails({ folder, home }: SavedWorld): Promise<WorldDetails> {
  if (!(await exists(folder))) throw new Error('That world is gone.');
  const root = await readNbt(folder, 'level.dat');
  const data = asMap(root?.Data);
  // 26.1 moved the players and the seed out of their old places. Before 1.7.6 players had their name on the file.
  const moved = await exists(join(folder, 'players', 'data'));
  const named = !moved && !(await exists(join(folder, 'playerdata')));
  const playersIn = moved ? join(folder, 'players', 'data') : join(folder, named ? 'players' : 'playerdata');
  const statsIn = moved ? join(folder, 'players', 'stats') : join(folder, 'stats');
  const inLevel = asMap(data.Player);
  const owner = uuidOf(data.singleplayer_uuid ?? inLevel.UUID, inLevel);
  const [generator, player, mods, players] = await Promise.all([
    readNbt(folder, 'data', 'minecraft', 'world_gen_settings.dat'),
    ownerOf(data, owner, playersIn, statsIn),
    modsOf(root ?? {}, folder),
    visitorsOf(home, owner, playersIn, statsIn),
  ]);

  const seed = asMap(generator?.data).seed ?? asMap(data.WorldGenSettings).seed ?? data.RandomSeed;
  const rules = asMap(data.difficulty_settings);
  const age = number(data.Time);
  const version = asMap(data.Version).Name;
  return {
    path: folder,
    readable: Object.keys(data).length > 0,
    seed: number(seed) === undefined ? undefined : String(seed),
    version: typeof version === 'string' ? version : undefined,
    difficulty: typeof rules.difficulty === 'string' ? rules.difficulty : DIFFICULTIES[number(data.Difficulty) ?? -1],
    locked: (rules.locked ?? data.DifficultyLocked) === 1,
    cheats: data.allowCommands === undefined ? undefined : data.allowCommands === 1,
    age: age === undefined ? undefined : age / TICKS,
    spawn: spawnOf(data),
    brands: texts(data.ServerBrands),
    mods,
    // Forge adds each mod's own data here, and those mods are listed already.
    packs: texts(asMap(data.DataPacks).Enabled).filter((pack) => pack !== 'vanilla' && !/^mod[:/]/.test(pack)).map((pack) => pack.replace(/^file\//, '')),
    player,
    players,
  };
}

/** Finds the names of players in a world. Mojang knows those with an account. The others have to be mentioned somewhere on this computer. */
export async function playerNames({ folder, home }: SavedWorld, ids: string[]): Promise<Record<string, string>> {
  const kind = (version: string) => ids.filter((player) => UUID.test(player) && player[14] === version);
  const offline = kind('3');
  const local = async () => offlineNames(offline, [
    ...listInstances().map((i) => join(gameDir(i.id), 'usercache.json')),
    ...(await filesIn(folder)),
    ...(await logsIn(join(home, 'logs'))),
  ]);
  const [accounts, others] = await Promise.all([accountNames(kind('4')), offline.length ? local() : {}]);
  return { ...accounts, ...others };
}
