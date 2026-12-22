import { readdir, readFile } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
import type { Instance, Loader } from '@shared/types';
import { hashFile, joinInside } from './files';
import { ensureFiles, type RemoteFile } from './http';
import { createInstance, deleteInstance, gameDir } from './instances';
import { fullLoaderVersion } from './loaders';
import * as modrinth from './modrinth';
import { openZip, writeZip } from './zip';

interface Index {
  formatVersion: number;
  game: string;
  versionId: string;
  name: string;
  summary?: string;
  files: {
    path: string;
    hashes: { sha1: string; sha512: string };
    env?: { client: string; server: string };
    downloads: string[];
    fileSize: number;
  }[];
  dependencies: Record<string, string>;
}

/** The hosts the .mrpack format allows files to come from. */
const HOSTS = new Set(['cdn.modrinth.com', 'github.com', 'raw.githubusercontent.com', 'gitlab.com']);
const LOADER_KEYS: Record<string, Loader> = { 'fabric-loader': 'fabric', forge: 'forge', neoforge: 'neoforge' };

export function readIndex(index: Index): { mc: string; loader: Loader; loaderVersion?: string; files: Index['files'] } {
  if (index.formatVersion !== 1 || index.game !== 'minecraft') throw new Error('This modpack uses a format XLauncher cannot read.');
  const { minecraft: mc, ...rest } = index.dependencies;
  if (!mc) throw new Error("This modpack doesn't say which Minecraft version it needs.");
  if (rest['quilt-loader']) throw new Error("This modpack needs the Quilt loader, which XLauncher doesn't support yet.");
  const key = Object.keys(rest).find((k) => LOADER_KEYS[k]);
  const files = index.files.filter((f) => f.env?.client !== 'unsupported');
  for (const file of files) {
    file.downloads = file.downloads.filter((d) => URL.canParse(d) && new URL(d).protocol === 'https:' && HOSTS.has(new URL(d).hostname));
    if (!file.downloads.length) throw new Error(`${file.path} comes from a site modpacks may not download from.`);
  }
  return { mc, loader: key ? LOADER_KEYS[key]! : 'vanilla', loaderVersion: key ? rest[key] : undefined, files };
}

export async function importPack(
  path: string,
  options: {
    ram: number;
    title?: string;
    scene?: Instance['scene'];
    pack?: Instance['pack'];
    signal?: AbortSignal;
    onCreated?: (instance: Instance) => void;
    onProgress?: (pct: number) => void;
  },
): Promise<Instance> {
  const zip = await openZip(path).catch(() => {
    throw new Error(`${basename(path)} isn't a modpack file.`);
  });
  let instance: Instance | undefined;
  try {
    if (zip.has('manifest.json') && !zip.has('modrinth.index.json')) {
      throw new Error("This is a CurseForge modpack. XLauncher can only import Modrinth's .mrpack files so far.");
    }
    if (!zip.has('modrinth.index.json')) throw new Error(`${basename(path)} isn't a modpack file.`);
    const index = JSON.parse((await zip.read('modrinth.index.json')).toString('utf8')) as Index;
    const { mc, loader, loaderVersion, files } = readIndex(index);
    const name = options.title ?? index.name;
    instance = await createInstance(
      {
        name, mc, loader, ram: options.ram,
        scene: options.scene ?? modrinth.sceneFor(name),
        loaderVersion: loaderVersion && (await fullLoaderVersion(loader, mc, loaderVersion)),
      },
      { pack: options.pack },
    );
    options.onCreated?.(instance);
    const dir = gameDir(instance.id);
    const total = files.reduce((n, f) => n + f.fileSize, 0) || 1;
    await ensureFiles(
      files.map((f): RemoteFile => ({ urls: f.downloads, path: joinInside(dir, f.path), sha512: f.hashes.sha512, size: f.fileSize })),
      { signal: options.signal, background: true, onProgress: (_, bytes) => options.onProgress?.(Math.min(99, Math.floor((bytes / total) * 100))) },
    );
    // Client overrides win over the shared ones, so they go last.
    for (const prefix of ['overrides/', 'client-overrides/']) {
      for (const entry of zip.names) {
        if (entry.startsWith(prefix)) await zip.extract(entry, joinInside(dir, entry.slice(prefix.length)));
      }
    }
    return instance;
  } catch (error) {
    if (instance) await deleteInstance(instance.id);
    throw error;
  } finally {
    zip.close();
  }
}

const PACKED = ['mods', 'config', 'defaultconfigs', 'kubejs', 'scripts', 'resourcepacks', 'shaderpacks', 'options.txt'];

async function walk(path: string): Promise<string[]> {
  const entries = await readdir(path, { withFileTypes: true }).catch(() => undefined);
  if (!entries) return (await readFile(path).catch(() => undefined)) ? [path] : [];
  return (await Promise.all(entries.map((e) => (e.isDirectory() ? walk(join(path, e.name)) : e.isFile() ? [join(path, e.name)] : [])))).flat();
}

/** Writes an .mrpack. Files Modrinth knows are linked, everything else is packed along. */
export async function exportPack(instance: Instance, to: string): Promise<void> {
  const dir = gameDir(instance.id);
  const found = (await Promise.all(PACKED.map((p) => walk(join(dir, p))))).flat();
  const hashed = await Promise.all(
    found.map(async (path) => ({
      path,
      name: relative(dir, path).split(sep).join('/'),
      sha1: /\.(jar|zip)(\.disabled)?$/.test(path) ? await hashFile(path) : '',
    })),
  );
  const hashes = hashed.map((f) => f.sha1).filter(Boolean);
  const versions = hashes.length ? await modrinth.versionsByHash(hashes) : {};
  const files: Index['files'] = [];
  const packed: typeof hashed = [];
  for (const file of hashed) {
    const match = versions[file.sha1]?.files.find((f) => f.hashes.sha1 === file.sha1);
    if (match) files.push({ path: file.name, hashes: match.hashes, downloads: [match.url], fileSize: match.size });
    else packed.push(file);
  }
  const dependencies: Record<string, string> = { minecraft: instance.mc };
  const key = Object.keys(LOADER_KEYS).find((k) => LOADER_KEYS[k] === instance.loader);
  if (key) {
    if (!instance.loaderVersion) throw new Error('Launch this instance once first, so its loader version is known.');
    dependencies[key] = instance.loader === 'fabric' ? instance.loaderVersion : instance.loaderVersion.replace(`${instance.mc}-`, '').replace(`-${instance.mc}`, '');
  }
  const index: Index = { formatVersion: 1, game: 'minecraft', versionId: '1.0.0', name: instance.name, files, dependencies };
  await writeZip(to, [
    { name: 'modrinth.index.json', data: () => Buffer.from(JSON.stringify(index, null, 2)) },
    ...packed.map((f) => ({ name: `overrides/${f.name}`, data: () => readFile(f.path) })),
  ]);
}

