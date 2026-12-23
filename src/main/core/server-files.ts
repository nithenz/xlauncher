import { basename } from 'node:path';
import type { Loader, ServerOptions, ServerPack } from '@shared/types';
import { DEFAULT_PORT, DIFFICULTIES, GAME_MODES } from '@shared/types';
import { joinInside } from './files';
import { openZip, type Archive } from './zip';

/** The values in a server.properties file. */
export function readProperties(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([^#!\s=:][^\s=:]*)\s*[=:]\s*(.*)$/.exec(line);
    if (match) values.set(match[1]!, match[2]!.trim());
  }
  return values;
}

/** Changes values and leaves every other line as it is. Values that aren't in the file yet go at the end. */
export function writeProperties(text: string, patch: Record<string, string>): string {
  const left = new Map(Object.entries(patch));
  const lines = text.split(/\r?\n/).map((line) => {
    const [key] = readProperties(line).keys();
    const value = key === undefined ? undefined : left.get(key);
    if (value === undefined) return line;
    left.delete(key!);
    return `${key}=${value}`;
  });
  while (lines.at(-1) === '') lines.pop();
  return [...lines, ...[...left].map(([key, value]) => `${key}=${value}`), ''].join('\n');
}

/** Older servers write these as a number and newer ones as a name. */
const pick = <T extends string>(names: readonly T[], value: string | undefined, usual: T): T =>
  names[Number(value || NaN)] ?? names.find((n) => n === value?.toLowerCase()) ?? usual;
const whole = (value: string | undefined, from: number, to: number, usual: number) => {
  const n = Number(value || NaN);
  return Number.isInteger(n) && n >= from && n <= to ? n : usual;
};

/** Without a value, a server uses the same ones. */
export function readOptions(text: string): ServerOptions {
  const values = readProperties(text);
  return {
    port: whole(values.get('server-port'), 1, 65535, DEFAULT_PORT),
    gamemode: pick(GAME_MODES, values.get('gamemode'), 'survival'),
    difficulty: pick(DIFFICULTIES, values.get('difficulty'), 'easy'),
    maxPlayers: whole(values.get('max-players'), 1, 1000, 20),
    whitelist: values.get('white-list') === 'true',
  };
}

/** Writes only what is given, and only values a server understands. Every version reads the numbers. */
export function writeOptions(text: string, patch: Partial<ServerOptions>): string {
  const now = readOptions(text);
  const out: Record<string, string> = {};
  if (patch.port !== undefined) out['server-port'] = String(whole(String(patch.port), 1024, 65535, now.port));
  if (patch.gamemode && GAME_MODES.includes(patch.gamemode)) out.gamemode = String(GAME_MODES.indexOf(patch.gamemode));
  if (patch.difficulty && DIFFICULTIES.includes(patch.difficulty)) out.difficulty = String(DIFFICULTIES.indexOf(patch.difficulty));
  if (patch.maxPlayers !== undefined) out['max-players'] = String(whole(String(patch.maxPlayers), 1, 1000, now.maxPlayers));
  if (typeof patch.whitelist === 'boolean') {
    out['white-list'] = String(patch.whitelist);
    // Without this, whoever is on the server already could stay. Versions before 1.13 don't know it and leave it alone.
    out['enforce-whitelist'] = String(patch.whitelist);
  }
  return writeProperties(text, out);
}

/** The folder everything in a pack is in, for a zip that was made from a folder instead of from what is inside. */
export function packRoot(names: string[]): string {
  const first = names[0]?.split('/')[0];
  // A pack with only mods in it has a single folder too, and that one belongs to the server.
  if (!first || /^(mods|config|libraries|world|scripts)$/i.test(first)) return '';
  return names.every((n) => n.startsWith(`${first}/`)) ? `${first}/` : '';
}

const FORGE_JAR = /^forge-(\d[\w.-]*?)(-universal|-installer|-shim|-server)?\.jar$/i;
const FORGE_FOLDER = /^libraries\/net\/minecraftforge\/forge\/(\d[^/]*)\//;
const FABRIC_JAR = /^fabric-server-mc\.([\w.-]+?)-loader\.([\w.+-]+?)-launcher\..*\.jar$/i;
const MOJANG_JAR = /^minecraft_server[.-](\d[\w.-]*)\.jar$/i;

type Setup = Pick<ServerPack, 'mc' | 'loader' | 'loaderVersion'>;

/** FTB renames Forge's jar. It still has Forge's version file inside, with an id like "1.7.10-Forge10.13.4.1614-1.7.10". */
async function readForgeJar(data: Buffer): Promise<Setup | undefined> {
  const jar = await openZip(data).catch(() => undefined);
  if (!jar) return undefined;
  try {
    if (!jar.has('version.json')) return undefined;
    const { id } = JSON.parse((await jar.read('version.json')).toString('utf8')) as { id?: string };
    const match = /^(\d[\d.]*)-Forge-?([\d.]+)/i.exec(id ?? '');
    return match ? { mc: match[1], loader: 'forge', loaderVersion: match[2] } : undefined;
  } catch {
    return undefined;
  } finally {
    jar.close();
  }
}

/** Works out what a server pack runs on from the files in it. */
export async function readServerPack(zip: Archive, path: string): Promise<ServerPack> {
  const root = packRoot(zip.names);
  const names = zip.names.map((n) => n.slice(root.length));
  if (names.includes('modrinth.index.json') || (names.includes('manifest.json') && names.some((n) => n.startsWith('overrides/')))) {
    throw new Error("This is the modpack for players. Its server files are a separate download, usually called a server pack.");
  }
  const pack: ServerPack = { path, name: basename(path).replace(/\.zip$/i, '').replace(/[_+]+/g, ' ').trim() };
  const forge = (version: string): Setup => ({ mc: version.split('-')[0], loader: 'forge', loaderVersion: version });
  const jars = names.filter((n) => !n.includes('/') && /\.jar$/i.test(n));

  const named = jars.map((n) => FORGE_JAR.exec(n)?.[1]).find((v) => v?.includes('-')) ?? names.map((n) => FORGE_FOLDER.exec(n)?.[1]).find(Boolean);
  if (named) return { ...pack, ...forge(named) };
  const fabric = jars.map((n) => FABRIC_JAR.exec(n)).find(Boolean);
  if (fabric) return { ...pack, mc: fabric[1], loader: 'fabric', loaderVersion: fabric[2] };
  for (const jar of jars) {
    const found = await readForgeJar(await zip.read(root + jar));
    if (found) return { ...pack, ...found };
  }
  // Mojang's own jar only says which version it is. With mods next to it, there is a loader too, and only the person knows which.
  const mc = jars.map((n) => MOJANG_JAR.exec(n)?.[1]).find(Boolean);
  const modded = names.some((n) => /^mods\/.*\.jar$/i.test(n));
  return { ...pack, mc, loader: mc && !modded ? ('vanilla' satisfies Loader) : undefined };
}

/** Unpacks a server pack. Agreeing to the EULA is up to the person, so the pack's own answer to it stays out. */
export async function unpackServerPack(zip: Archive, dir: string): Promise<void> {
  const root = packRoot(zip.names);
  for (const entry of zip.names) {
    const name = entry.slice(root.length);
    if (name && name.toLowerCase() !== 'eula.txt') await zip.extract(entry, joinInside(dir, name));
  }
}
