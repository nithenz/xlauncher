import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { McVersion } from '@shared/types';
import { readJson, writeFileSafe } from './files';
import { ensureFiles, fetchCached, type RemoteFile } from './http';
import { paths } from './paths';
import { allowed, type Rule, type Target } from './platform';

const MANIFEST = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
export const LIBRARY_HOST = 'https://libraries.minecraft.net/';
const ASSET_HOST = 'https://resources.download.minecraft.net/';

interface Artifact {
  path?: string;
  sha1?: string;
  size?: number;
  url: string;
}

export interface Library {
  name: string;
  url?: string;
  sha1?: string;
  size?: number;
  rules?: Rule[];
  natives?: Partial<Record<string, string>>;
  extract?: { exclude?: string[] };
  downloads?: { artifact?: Artifact; classifiers?: Record<string, Artifact> };
  /** Old Forge lists: false marks files only a server needs. */
  clientreq?: boolean;
  /** Old Forge lists: true marks files a server needs. */
  serverreq?: boolean;
}

export type Argument = string | { rules?: Rule[]; value: string | string[] };

export interface VersionJson {
  id: string;
  inheritsFrom?: string;
  type?: string;
  mainClass: string;
  minecraftArguments?: string;
  arguments?: { game?: Argument[]; jvm?: Argument[]; 'default-user-jvm'?: Argument[] };
  assets?: string;
  assetIndex?: Artifact & { id: string; totalSize?: number };
  downloads?: { client?: Artifact; server?: Artifact };
  javaVersion?: { component: string; majorVersion: number };
  libraries: Library[];
  logging?: { client?: { argument: string; file: Artifact & { id: string } } };
}

interface Manifest {
  latest: { release: string; snapshot: string };
  versions: { id: string; type: McVersion['type']; url: string; sha1: string; releaseTime: string }[];
}

export const manifest = () => fetchCached<Manifest>('version_manifest_v2', MANIFEST);

export async function versionList(): Promise<McVersion[]> {
  const { versions } = await manifest();
  return versions.map((v) => ({ id: v.id, type: v.type, released: v.releaseTime }));
}

/** Reads one version file, fetching it first if it is one of Mojang's. */
export async function versionJson(id: string): Promise<VersionJson> {
  const file = paths.versionJson(id);
  let offline: unknown;
  const entry = await manifest().then(
    (m) => m.versions.find((v) => v.id === id),
    (error: unknown) => void (offline = error),
  );
  if (entry) {
    const raw = await readFile(file).catch(() => undefined);
    const fresh = raw && createHash('sha1').update(raw).digest('hex') === entry.sha1;
    if (!fresh) await ensureFiles([{ urls: [entry.url], path: file, sha1: entry.sha1 }]);
  }
  const json = await readJson<VersionJson>(file);
  if (!json) throw offline ?? new Error(`Minecraft ${id} isn't in Mojang's version list.`);
  return json;
}

export const saveVersionJson = (json: VersionJson) =>
  writeFileSafe(paths.versionJson(json.id), JSON.stringify(json, null, 2));

/** group:artifact:version[:classifier][@ext] */
export function mavenPath(name: string): string {
  const [coords = '', ext = 'jar'] = name.split('@');
  const [group = '', artifact = '', version = '', classifier] = coords.split(':');
  const file = `${artifact}-${version}${classifier ? `-${classifier}` : ''}.${ext}`;
  return `${group.replaceAll('.', '/')}/${artifact}/${version}/${file}`;
}

const libraryKey = (name: string) => {
  const [group, artifact, , classifier = ''] = name.split('@')[0]!.split(':');
  return `${group}:${artifact}:${classifier}`;
};

/** Lays a loader's version file over the Minecraft version it builds on. */
export function mergeVersions(child: VersionJson, parent: VersionJson): VersionJson {
  const own = new Set(child.libraries.map((l) => libraryKey(l.name)));
  const join = (key: 'game' | 'jvm' | 'default-user-jvm') => [
    ...(parent.arguments?.[key] ?? []),
    ...(child.arguments?.[key] ?? []),
  ];
  return {
    ...parent,
    ...child,
    inheritsFrom: undefined,
    libraries: [...child.libraries, ...parent.libraries.filter((l) => !own.has(libraryKey(l.name)))],
    arguments:
      parent.arguments || child.arguments
        ? { game: join('game'), jvm: join('jvm'), 'default-user-jvm': join('default-user-jvm') }
        : undefined,
    minecraftArguments: child.minecraftArguments ?? parent.minecraftArguments,
    assetIndex: child.assetIndex ?? parent.assetIndex,
    assets: child.assets ?? parent.assets,
    downloads: { ...parent.downloads, ...child.downloads },
    javaVersion: child.javaVersion ?? parent.javaVersion,
    logging: child.logging?.client ? child.logging : parent.logging,
  };
}

export async function resolveVersion(id: string): Promise<VersionJson> {
  const json = await versionJson(id);
  if (!json.inheritsFrom) return json;
  return mergeVersions(json, await resolveVersion(json.inheritsFrom));
}

export interface PlannedLibrary {
  /** Its Maven name, with the classifier of the file this computer needs. */
  name: string;
  path: string;
  size?: number;
}

export interface LibraryPlan {
  libraries: PlannedLibrary[];
  files: RemoteFile[];
  classpath: string[];
  natives: { jar: string; exclude: string[] }[];
}

/** Works out which library files this computer needs and what goes on the classpath. */
export function planLibraries(version: VersionJson, target: Target): LibraryPlan {
  const plan: LibraryPlan = { libraries: [], files: [], classpath: [], natives: [] };
  const seen = new Set<string>();
  const add = (name: string, path: string, artifact: Partial<Artifact>, urls: string[]) => {
    const full = join(paths.libraries, path);
    plan.libraries.push({ name, path: full, size: artifact.size });
    // Forge leaves the address empty for files its installer makes on this computer.
    if (urls.length) plan.files.push({ urls, path: full, sha1: artifact.sha1, size: artifact.size });
    return full;
  };

  for (const library of version.libraries) {
    if (library.clientreq === false || !allowed(library.rules, target)) continue;
    const { artifact, classifiers } = library.downloads ?? {};

    const native = library.natives?.[target.os]?.replace('${arch}', target.arch === 'x86' ? '32' : '64');
    if (native) {
      const file = classifiers?.[native];
      const name = `${library.name}:${native}`;
      const path = file?.path ?? mavenPath(name);
      const url = file?.url ?? `${library.url ?? LIBRARY_HOST}${path}`;
      if (file || !library.downloads) {
        plan.natives.push({ jar: add(name, path, file ?? {}, [url]), exclude: library.extract?.exclude ?? ['META-INF/'] });
      }
    }

    if (library.downloads ? !artifact : library.natives) continue;
    const path = artifact?.path ?? mavenPath(library.name);
    const bases = library.url ? [library.url, 'https://maven.minecraftforge.net/', LIBRARY_HOST] : [LIBRARY_HOST];
    const urls = artifact
      ? artifact.url ? [artifact.url] : []
      : [...new Set(bases)].map((base) => `${base.replace(/^http:/, 'https:').replace(/\/?$/, '/')}${path}`);
    const full = add(library.name, path, artifact ?? { sha1: library.sha1, size: library.size }, urls);
    if (!seen.has(full)) plan.classpath.push(full);
    seen.add(full);
  }
  return plan;
}

/** Whether Mojang ships native libraries for this version that run on ARM without translation. */
export function runsOnArm(version: VersionJson, os: Target['os']): boolean {
  const names = version.libraries.map((l) => l.name);
  const label = os === 'osx' ? 'natives-macos' : `natives-${os}`;
  const bundled = names.some((n) => n.includes(':natives-')) || version.libraries.some((l) => l.natives);
  return !bundled || names.some((n) => n.endsWith(`:${label}-arm64`));
}

export interface AssetIndex {
  virtual?: boolean;
  map_to_resources?: boolean;
  objects: Record<string, { hash: string; size: number }>;
}

export const assetObject = (hash: string) => join(paths.assets, 'objects', hash.slice(0, 2), hash);

export async function assetIndex(version: VersionJson, signal?: AbortSignal): Promise<AssetIndex> {
  const index = version.assetIndex;
  if (!index) return { objects: {} };
  const path = join(paths.assets, 'indexes', `${index.id}.json`);
  await ensureFiles([{ urls: [index.url], path, sha1: index.sha1, size: index.size }], { signal });
  return (await readJson<AssetIndex>(path)) ?? { objects: {} };
}

export const planAssets = (index: AssetIndex): RemoteFile[] =>
  Object.values(index.objects).map(({ hash, size }) => ({
    urls: [`${ASSET_HOST}${hash.slice(0, 2)}/${hash}`],
    path: assetObject(hash),
    sha1: hash,
    size,
  }));
