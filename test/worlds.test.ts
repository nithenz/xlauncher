import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInstance, gameDir, loadInstances } from '../src/main/core/instances';
import { offlineId } from '../src/main/core/offline-names';
import { setRoot } from '../src/main/core/paths';
import { playerNames, worldChunks, worldDetails, worldFolder, worldSize } from '../src/main/core/worlds';

type Tag = [type: number, data: Buffer];
const write = (size: number, fill: (b: Buffer) => void) => {
  const b = Buffer.alloc(size);
  fill(b);
  return b;
};
const word = (s: string) => Buffer.concat([write(2, (b) => b.writeUInt16BE(Buffer.byteLength(s))), Buffer.from(s)]);
const byte = (n: number): Tag => [1, write(1, (b) => b.writeInt8(n))];
const int = (n: number): Tag => [3, write(4, (b) => b.writeInt32BE(n))];
const long = (n: bigint): Tag => [4, write(8, (b) => b.writeBigInt64BE(n))];
const double = (n: number): Tag => [6, write(8, (b) => b.writeDoubleBE(n))];
const text = (s: string): Tag => [8, word(s)];
const list = (...tags: Tag[]): Tag => [9, Buffer.concat([Buffer.from([tags[0]?.[0] ?? 0]), int(tags.length)[1], ...tags.map((t) => t[1])])];
const map = (tags: Record<string, Tag>): Tag =>
  [10, Buffer.concat([...Object.entries(tags).flatMap(([name, [type, data]]) => [Buffer.from([type]), word(name), data]), Buffer.from([0])])];
const ints = (...n: number[]): Tag => [11, Buffer.concat([int(n.length)[1], ...n.map((i) => int(i)[1])])];
const nbt = (tags: Record<string, Tag>) => gzipSync(Buffer.concat([Buffer.from([10, 0, 0]), map(tags)[1]]));

const SEED = -7379792620528906219n;
const UUID = '069a79f4-44e9-4726-a5be-fca90e38aaf5';
const FRIEND = '853c80ef-3c37-49fd-aa49-938b674adae6';
const UUID_INTS = [0x069a79f4, 0x44e94726, 0xa5befca9 | 0, 0x0e38aaf5];
let dir: string;
let id: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'xl-worlds-'));
  await setRoot(dir);
  await loadInstances();
  ({ id } = await createInstance({ name: 'Worlds', scene: 'cherry', mc: '26.2', loader: 'fabric', ram: 4 }));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const save = async (files: Record<string, Buffer | string>) => {
  for (const [name, data] of Object.entries(files)) {
    const path = join(worldFolder(id, 'Home'), name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
  }
};

describe('world details', () => {
  it('reads the layout since 26.1', async () => {
    await save({
      'level.dat': nbt({
        Data: map({
          LevelName: text('Home'), Time: long(72_000n), allowCommands: byte(1), Version: map({ Name: text('26.2') }),
          difficulty_settings: map({ difficulty: text('hard'), hardcore: byte(0), locked: byte(1) }),
          spawn: map({ dimension: text('minecraft:overworld'), pos: ints(8, 64, -12) }),
          singleplayer_uuid: ints(...UUID_INTS), ServerBrands: list(text('vanilla'), text('fabric')),
          DataPacks: map({ Enabled: list(text('vanilla'), text('fabric-api'), text('file/terralith.zip')) }),
        }),
      }),
      'data/minecraft/world_gen_settings.dat': nbt({ data: map({ seed: long(SEED) }) }),
      [`players/data/${UUID}.dat`]: nbt({ Pos: list(double(-0.5), double(70), double(3.9)), Dimension: text('minecraft:the_nether'), XpLevel: int(31) }),
      [`players/data/${UUID}.dat_old`]: '',
      [`players/data/${FRIEND}.dat`]: nbt({}),
      [`players/stats/${FRIEND}.json`]: JSON.stringify({ stats: { 'minecraft:custom': { 'minecraft:play_time': 48_000 } } }),
      [`players/stats/${UUID}.json`]: JSON.stringify({ stats: { 'minecraft:custom': { 'minecraft:play_time': 24_000, 'minecraft:deaths': 4 } } }),
    });
    await writeFile(join(gameDir(id), 'usercache.json'), JSON.stringify([{ name: 'Alex', uuid: FRIEND, expiresOn: '2026-12-01 00:00:00 +0000' }]));
    expect(await worldDetails(id, 'Home')).toEqual({
      path: worldFolder(id, 'Home'), readable: true, seed: String(SEED), version: '26.2', difficulty: 'hard', locked: true, cheats: true, age: 3600,
      spawn: { x: 8, y: 64, z: -12, dimension: 'minecraft:overworld' }, brands: ['vanilla', 'fabric'], mods: [], packs: ['fabric-api', 'terralith.zip'],
      player: { position: { x: -1, y: 70, z: 3, dimension: 'minecraft:the_nether' }, level: 31, played: 1200, deaths: 4 },
      players: [{ id: FRIEND, name: 'Alex', played: 2400 }, { id: UUID, name: undefined, played: 1200 }],
    });
  });

  it('reads the layout before 26.1, with the mods of a NeoForge world', async () => {
    await save({
      'level.dat': nbt({
        Data: map({
          Difficulty: byte(2), SpawnX: int(1), SpawnY: int(2), SpawnZ: int(3), WorldGenSettings: map({ seed: long(42n) }),
          Player: map({ UUID: ints(...UUID_INTS), Pos: list(double(1), double(2), double(3)), Dimension: text('twilightforest:twilight_forest') }),
          DataPacks: map({ Enabled: list(text('vanilla'), text('mod:jei'), text('mod/create')) }),
        }),
        fml: map({
          LoadingModList: list(...[['minecraft', '1.21.1'], ['jei', '19.21.0'], ['create', '6.0.4']].map(([mod, version]) => map({ ModId: text(mod!), ModVersion: text(version!) }))),
        }),
      }),
      [`playerdata/${UUID}.dat`]: nbt({}),
      [`stats/${UUID}.json`]: '{"stats":{}}',
    });
    expect(await worldDetails(id, 'Home')).toMatchObject({
      seed: '42', difficulty: 'normal', locked: false, cheats: undefined, spawn: { x: 1, y: 2, z: 3, dimension: 'minecraft:overworld' },
      mods: [{ id: 'create', version: '6.0.4' }, { id: 'jei', version: '19.21.0' }], packs: [], players: [{ id: UUID }],
      player: { position: { dimension: 'twilightforest:twilight_forest' }, deaths: 0, played: undefined },
    });
  });

  it('reads a 1.12 Forge world', async () => {
    const [most, least] = [0x069a79f444e94726n, BigInt.asIntN(64, 0xa5befca90e38aaf5n)];
    await save({
      'level.dat': nbt({
        Data: map({ RandomSeed: long(SEED), Player: map({ UUIDMost: long(most), UUIDLeast: long(least), Pos: list(double(1), double(2), double(3)), Dimension: int(-1) }) }),
        FML: map({ ModList: list(...['minecraft', 'mcp', 'FML', 'forge', 'ic2'].map((mod) => map({ ModId: text(mod), ModVersion: text('1') }))) }),
      }),
      [`stats/${UUID}.json`]: '{"stat.playOneMinute":2000,"stat.deaths":7}',
    });
    expect(await worldDetails(id, 'Home')).toMatchObject({
      seed: String(SEED), mods: [{ id: 'forge' }, { id: 'ic2' }], player: { position: { dimension: 'minecraft:the_nether' }, played: 100, deaths: 7 },
    });
  });

  it('finds the mods in what older Fabric versions saved', async () => {
    await save({
      'level.dat': nbt({ Data: map({ LevelName: text('Home') }) }),
      'data/fabricRegistry.dat': nbt({
        version: int(1),
        registries: map({
          'minecraft:block': map({ 'minecraft:stone': int(1), 'create:shaft': int(2), 'create:cogwheel': int(3) }),
          'minecraft:item': map({ 'adorn:sofa': int(4) }),
        }),
      }),
    });
    expect((await worldDetails(id, 'Home')).mods).toEqual([{ id: 'adorn' }, { id: 'create' }]);
  });

  it('takes the names from the files of worlds before 1.7.6', async () => {
    await save({ 'level.dat': nbt({ Data: map({ RandomSeed: long(1n) }) }), 'players/Steve.dat': nbt({}), 'players/Alex.dat': nbt({}) });
    expect((await worldDetails(id, 'Home')).players).toEqual([{ id: 'Alex', name: 'Alex' }, { id: 'Steve', name: 'Steve' }]);
  });

  it('says so when level.dat is damaged, and still measures the world', async () => {
    await save({ 'level.dat': 'nonsense', 'region/r.0.0.mca': Buffer.alloc(100) });
    expect(await worldDetails(id, 'Home')).toMatchObject({ readable: false, brands: [], mods: [], packs: [], players: [], player: undefined });
    expect(await worldSize(id, 'Home')).toBe(108);
  });

  it('counts the chunks of each dimension, in either layout', async () => {
    const region = (...places: number[]) => write(8192, (b) => places.forEach((place) => b.writeUInt32BE(0x201, place * 4)));
    await save({
      'region/r.0.0.mca': region(0, 5, 1023), 'region/r.-1.0.mca': region(7), 'region/r.0.0.mcr': region(1), 'region/r.1.1.mca': '',
      'DIM-1/region/r.0.0.mca': region(1, 2), 'DIM1/data/raids.dat': '', 'DIM7/region/r.0.0.mca': region(3),
      'dimensions/moons/far/first/region/r.0.0.mca': region(1, 2, 3, 4, 5),
    });
    expect(await worldChunks(id, 'Home')).toEqual([
      { dimension: 'moons:far/first', count: 5 }, { dimension: 'minecraft:overworld', count: 4 }, { dimension: 'minecraft:the_nether', count: 2 }, { dimension: 'DIM7', count: 1 },
    ]);
    await rm(worldFolder(id, 'Home'), { recursive: true });
    await save({ 'dimensions/minecraft/overworld/region/r.0.0.mca': region(1, 2), 'dimensions/minecraft/the_end/region/r.0.0.mca': region(1) });
    expect(await worldChunks(id, 'Home')).toEqual([{ dimension: 'minecraft:overworld', count: 2 }, { dimension: 'minecraft:the_end', count: 1 }]);
  });

  it('only looks inside the saves folder', async () => {
    await expect(worldDetails(id, 'Gone')).rejects.toThrow('gone');
    await expect(worldDetails(id, '../mods')).rejects.toThrow('Invalid name');
  });
});

it('asks Mojang only for the names of accounts, and only once', async () => {
  await save({ 'level.dat': nbt({}) });
  const offline = '5627dd98-e6be-3c21-b8a8-e92344183641';
  const fetch = vi.fn(async (url: string) => (url.endsWith(UUID.replaceAll('-', '')) ? Response.json({ name: 'Steve' }) : new Response(null, { status: 204 })));
  vi.stubGlobal('fetch', fetch);
  try {
    expect(await playerNames(id, 'Home', [UUID, FRIEND, offline, '../../config'])).toEqual({ [UUID]: 'Steve' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await playerNames(id, 'Home', [UUID])).toEqual({ [UUID]: 'Steve' });
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('works out who played without an account from names that are mentioned somewhere', async () => {
  expect(offlineId('Steve')).toBe('5627dd98-e6be-3c21-b8a8-e92344183641');
  const ids = Object.fromEntries(['Kept_By_Server', 'InScoreboard', 'InOldLog', 'InOtherCopy', 'Nowhere'].map((name) => [name, offlineId(name)]));
  await save({
    'level.dat': nbt({}),
    [`playerdata/${ids.Kept_By_Server}.dat`]: nbt({ bukkit: map({ lastKnownName: text('Kept_By_Server') }) }),
    'data/scoreboard.dat': nbt({ data: map({ PlayerScores: list(map({ Name: text('InScoreboard') })) }) }),
    'region/r.0.0.mca': 'Nowhere',
  });
  const logs = join(gameDir(id), 'logs');
  await mkdir(logs, { recursive: true });
  await writeFile(join(logs, '2026-01-01-1.log.gz'), gzipSync('[10:00:00] [Server thread/INFO]: InOldLog[/127.0.0.1:5] logged in\n'));
  const other = await createInstance({ name: 'Other', scene: 'cherry', mc: '26.2', loader: 'fabric', ram: 4 });
  await writeFile(join(gameDir(other.id), 'usercache.json'), JSON.stringify([{ name: 'InOtherCopy', uuid: ids.InOtherCopy }]));
  const { Nowhere: missing, ...found } = ids;
  expect(await playerNames(id, 'Home', [...Object.values(found), missing!])).toEqual(Object.fromEntries(Object.entries(found).map(([name, uuid]) => [uuid, name])));
});
