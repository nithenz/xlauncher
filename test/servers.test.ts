import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { NetworkInterfaceInfo } from 'node:os';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NewServer } from '../src/shared/types';
import { exists } from '../src/main/core/files';
import { createInstance, gameDir, loadInstances } from '../src/main/core/instances';
import { parsePlain } from '../src/main/core/logs';
import type { VersionJson } from '../src/main/core/meta';
import { paths, setRoot } from '../src/main/core/paths';
import { packRoot, readOptions, readServerPack, writeOptions } from '../src/main/core/server-files';
import { legacyServerLibraries, log4jFix } from '../src/main/core/server-install';
import { lanAddresses, playersAfter } from '../src/main/core/server-run';
import { cleanServerPatch, createServer, deleteServer, getServer, listServers, loadServers, serverDir, serverFolder, serverOptions, setServerOptions } from '../src/main/core/servers';
import { openZip, writeZip } from '../src/main/core/zip';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'xl-servers-'));
  await setRoot(dir);
  await loadInstances();
  await loadServers();
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const setup: NewServer = { name: 'Our server', scene: 'city', mc: '1.7.10', loader: 'vanilla', ram: 2, eula: true };
const zipOf = async (name: string, files: Record<string, string | Buffer>) => {
  const path = join(dir, name);
  await writeZip(path, Object.entries(files).map(([n, d]) => ({ name: n, data: () => Buffer.from(d) })));
  return path;
};
const read = async (path: string) => {
  const zip = await openZip(path);
  try {
    return await readServerPack(zip, path);
  } finally {
    zip.close();
  }
};

describe('server options', () => {
  it('reads what old and new servers write, and falls back on what a server uses', () => {
    expect(readOptions('')).toEqual({ port: 25565, gamemode: 'survival', difficulty: 'easy', maxPlayers: 20, whitelist: false });
    expect(readOptions('gamemode=1\ndifficulty=3\nserver-port=25570\nwhite-list=true')).toMatchObject({ gamemode: 'creative', difficulty: 'hard', port: 25570, whitelist: true });
    expect(readOptions('gamemode=adventure\r\ndifficulty=peaceful\r\nmax-players=5\r\n')).toMatchObject({ gamemode: 'adventure', difficulty: 'peaceful', maxPlayers: 5 });
    expect(readOptions('server-port=\ngamemode=nonsense\nmax-players=-1')).toMatchObject({ port: 25565, gamemode: 'survival', maxPlayers: 20 });
  });

  it('changes only what is asked for and keeps the rest of the file', () => {
    const before = '#Minecraft server properties\nmotd=Hello \\= world\nserver-port=25565\ngamemode=survival\n';
    const after = writeOptions(before, { port: 25570, difficulty: 'hard' });
    expect(after).toBe('#Minecraft server properties\nmotd=Hello \\= world\nserver-port=25570\ngamemode=survival\ndifficulty=3\n');
    expect(writeOptions(before, {})).toBe(before);
  });

  it('refuses values that a server could not use', () => {
    const odd = { port: 80, maxPlayers: 0, gamemode: 'x\nop=1' } as unknown as Parameters<typeof writeOptions>[1];
    expect(readOptions(writeOptions('server-port=25570', odd))).toMatchObject({ port: 25570, maxPlayers: 20, gamemode: 'survival' });
  });
});

describe('server packs', () => {
  it('knows Forge by its jar, by its folder, and by the version file in a renamed jar', async () => {
    expect(await read(await zipOf('a.zip', { 'forge-1.7.10-10.13.4.1614-1.7.10-universal.jar': '', 'mods/a.jar': '' })))
      .toMatchObject({ mc: '1.7.10', loader: 'forge', loaderVersion: '1.7.10-10.13.4.1614-1.7.10' });
    expect(await read(await zipOf('b.zip', { 'run.sh': '', 'libraries/net/minecraftforge/forge/1.20.1-47.4.0/unix_args.txt': '' })))
      .toMatchObject({ mc: '1.20.1', loader: 'forge', loaderVersion: '1.20.1-47.4.0' });
    const forge = await readFile(await zipOf('forge.jar', { 'version.json': '{"id":"1.7.10-Forge10.13.4.1614-1.7.10"}' }));
    expect(await read(await zipOf('FTBInfinityServer_3.1.0.zip', { 'FTBServer-1.7.10-1614.jar': forge, 'minecraft_server.1.7.10.jar': '', 'mods/a.jar': '' })))
      .toEqual({ path: join(dir, 'FTBInfinityServer_3.1.0.zip'), name: 'FTBInfinityServer 3.1.0', mc: '1.7.10', loader: 'forge', loaderVersion: '10.13.4.1614' });
  });

  it('knows Fabric and plain servers, and says nothing when it is not sure', async () => {
    expect(await read(await zipOf('c.zip', { 'fabric-server-mc.1.21.1-loader.0.16.10-launcher.1.0.1.jar': '' }))).toMatchObject({ mc: '1.21.1', loader: 'fabric', loaderVersion: '0.16.10' });
    expect(await read(await zipOf('d.zip', { 'minecraft_server.1.6.4.jar': '' }))).toMatchObject({ mc: '1.6.4', loader: 'vanilla' });
    expect(await read(await zipOf('e.zip', { 'minecraft_server.1.6.4.jar': '', 'mods/a.jar': '' }))).toMatchObject({ mc: '1.6.4', loader: undefined });
    expect(await read(await zipOf('f.zip', { 'mods/a.jar': 'not a jar', 'start.sh': '' }))).toMatchObject({ mc: undefined, loader: undefined });
  });

  it('refuses the pack for players', async () => {
    await expect(read(await zipOf('g.zip', { 'manifest.json': '{}', 'overrides/config/a.cfg': '' }))).rejects.toThrow('for players');
    await expect(read(await zipOf('h.mrpack', { 'modrinth.index.json': '{}' }))).rejects.toThrow('for players');
  });

  it('looks inside the one folder that some packs are in', () => {
    expect(packRoot(['Pack/mods/a.jar', 'Pack/start.sh'])).toBe('Pack/');
    expect(packRoot(['mods/a.jar', 'mods/b.jar'])).toBe('');
    expect(packRoot(['mods/a.jar', 'start.sh'])).toBe('');
    expect(packRoot([])).toBe('');
  });
});

describe('servers', () => {
  it('only makes one after the person agreed to the EULA', async () => {
    await expect(createServer({ ...setup, eula: false })).rejects.toThrow('EULA');
    await expect(createServer({ ...setup, loader: 'neoforge' })).rejects.toThrow('loader');
    expect(listServers()).toEqual([]);
    expect(await exists(paths.servers)).toBe(false);
  });

  it('gives each its own port and is still there after a restart', async () => {
    const a = await createServer(setup);
    const b = await createServer(setup);
    expect([(await serverOptions(a.id)).port, (await serverOptions(b.id)).port]).toEqual([25565, 25566]);
    await setServerOptions(a.id, { port: 25566, whitelist: true });
    expect(await serverOptions(a.id)).toMatchObject({ port: 25566, whitelist: true });
    await loadServers();
    expect(getServer(a.id)).toEqual(a);
    await deleteServer(a.id);
    expect(await exists(serverFolder(a.id))).toBe(false);
    expect(listServers().map((s) => s.id)).toEqual([b.id]);
  });

  it('unpacks a server pack without its answer to the EULA', async () => {
    const pack = await zipOf('p.zip', { 'Pack/mods/a.jar': 'mod', 'Pack/eula.txt': 'eula=false', 'Pack/server.properties': 'motd=Hi\nserver-port=25565\nlevel-type=BIOMESOP' });
    await createServer(setup);
    const { id } = await createServer({ ...setup, pack });
    const file = (name: string) => readFile(join(serverDir(id), name), 'utf8');
    expect(await file('mods/a.jar')).toBe('mod');
    expect(await file('eula.txt')).toBe('eula=true\n');
    expect(await file('server.properties')).toBe('motd=Hi\nserver-port=25566\nlevel-type=BIOMESOP\n');
  });

  it('starts from a copy of a world', async () => {
    const instance = await createInstance({ name: 'Mine', scene: 'cherry', mc: '1.7.10', loader: 'vanilla', ram: 2 });
    await mkdir(join(gameDir(instance.id), 'saves/Home'), { recursive: true });
    await writeFile(join(gameDir(instance.id), 'saves/Home/level.dat'), 'x');
    const { id } = await createServer({ ...setup, world: { instanceId: instance.id, world: 'Home' } });
    expect(await readFile(join(serverDir(id), 'world/level.dat'), 'utf8')).toBe('x');
    expect(await readFile(join(serverDir(id), 'server.properties'), 'utf8')).toContain('level-name=world');
    // One that can't be made leaves nothing behind.
    await expect(createServer({ ...setup, world: { instanceId: instance.id, world: 'Gone' } })).rejects.toThrow('gone');
    await expect(createServer({ ...setup, world: { instanceId: instance.id, world: '../..' } })).rejects.toThrow('Invalid name');
    expect(listServers().map((s) => s.id)).toEqual([id]);
  });

  it('keeps only sensible changes', () => {
    expect(cleanServerPatch({ name: '  ', ram: 500, scene: 'nope' as 'city' })).toEqual({ ram: 64 });
  });
});

describe('running a server', () => {
  it('closes the Log4j hole in the versions that have it', () => {
    const fix = (mc: string) => log4jFix(mc).args.join().replace(/=.*[/\\]/, '=');
    expect(['1.6.4', '1.7.2', '1.7.10', '1.11.2', '1.12', '1.16.5', '1.17.1', '1.18', '1.18.1', '26.4.1'].map(fix)).toEqual([
      '', ...Array(3).fill('-Dlog4j.configurationFile=server-log4j2_17-111.xml'), ...Array(2).fill('-Dlog4j.configurationFile=server-log4j2_112-116.xml'),
      ...Array(2).fill('-Dlog4j2.formatMsgNoLookups=true'), '', '',
    ]);
  });

  it('takes the libraries that an old Forge lists for servers', () => {
    const version = { id: 'f', mainClass: '', libraries: [
      { name: 'net.minecraftforge:forge:1' }, { name: 'org.lwjgl:lwjgl:2' }, { name: 'lzma:lzma:0.0.1', serverreq: true }, { name: 'a:server-only:1', serverreq: true, clientreq: false },
    ] } satisfies VersionJson;
    const { libraries } = legacyServerLibraries(version);
    expect(libraries.map((l) => l.name)).toEqual(['net.minecraftforge:forge:1', 'lzma:lzma:0.0.1', 'a:server-only:1']);
    // A library that isn't for players is still for the server.
    expect(libraries.every((l) => l.clientreq === undefined)).toBe(true);
  });

  it('follows who joins and leaves, but not what they write', () => {
    const after = (lines: string[]) => lines.reduce(playersAfter, [] as string[]);
    expect(after(['Moss joined the game', 'Alex joined the game', 'Moss joined the game', 'Moss left the game'])).toEqual(['Alex']);
    expect(after(['<Moss> Alex joined the game', '[Moss: Alex joined the game]', 'Nobody left the game'])).toEqual([]);
    expect(after(['Moss (formerly known as Fern) joined the game'])).toEqual(['Moss']);
  });

  it('puts the address of the home network first', () => {
    const at = (address: string, internal = false, family = 'IPv4') => ({ address, internal, family }) as NetworkInterfaceInfo;
    expect(lanAddresses({ lo: [at('127.0.0.1', true)], vpn: [at('10.8.0.2'), at('fe80::1', false, 'IPv6')], docker: [at('172.17.0.1')], en0: [at('192.168.1.20')], odd: [at('169.254.3.4')] }))
      .toEqual(['192.168.1.20', '10.8.0.2', '172.17.0.1']);
  });

  it('reads the log of servers before 1.7, with and without Forge', () => {
    expect(parsePlain('2013-07-08 19:02:11 [INFO] Done (2.7s)! For help, type "help" or "?"')).toEqual({ time: '19:02:11', level: 'INFO', text: 'Done (2.7s)! For help, type "help" or "?"' });
    expect(parsePlain('2013-07-08 19:02:11 [INFO] [Minecraft-Server] Moss joined the game').text).toBe('Moss joined the game');
    expect(parsePlain('2013-07-08 19:02:11 [SEVERE] [ForgeModLoader] Broken')).toMatchObject({ level: 'ERROR', text: '[ForgeModLoader] Broken' });
  });
});
