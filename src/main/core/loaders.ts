import { spawn } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Instance, Loader } from '@shared/types';
import { exists, joinInside, readJson, writeJson } from './files';
import { ensureFiles, fetchCached, fetchJson } from './http';
import { javaEnv } from './java';
import { mavenPath, saveVersionJson, type VersionJson } from './meta';
import { paths } from './paths';
import { compareVersions } from './platform';
import { openZip, type Archive } from './zip';

const FABRIC = 'https://meta.fabricmc.net/v2/versions';
const FORGE_MAVEN = 'https://maven.minecraftforge.net/net/minecraftforge/forge';
const FORGE_FILES = 'https://files.minecraftforge.net/net/minecraftforge/forge';
const NEO_MAVEN = 'https://maven.neoforged.net/releases/net/neoforged';
const NEO_API = 'https://maven.neoforged.net/api/maven/versions/releases/net/neoforged';

const newest = (list: string[]) => [...list].sort(compareVersions).at(-1);
const newestStable = (list: string[]) => newest(list.filter((v) => !/alpha|beta|rc|snapshot/i.test(v))) ?? newest(list);

async function fabricVersions(mc: string): Promise<string[]> {
  const games = await fetchCached<{ version: string }[]>('fabric-games', `${FABRIC}/game`);
  if (!games.some((g) => g.version === mc)) return [];
  const loaders = await fetchCached<{ version: string; stable: boolean }[]>('fabric-loaders', `${FABRIC}/loader`);
  const stable = loaders.filter((l) => l.stable);
  return (stable.length ? stable : loaders).map((l) => l.version);
}

/** Forge lists builds as "1.20.1-47.4.0", and as "1.7.10-10.13.4.1614-1.7.10" for some old versions. */
async function forgeVersions(mc: string): Promise<string[]> {
  const all = await fetchCached<Record<string, string[]>>('forge-versions', `${FORGE_FILES}/maven-metadata.json`);
  // Builds older than 1.5.2 came without an installer.
  return compareVersions(mc, '1.5.2') < 0 ? [] : (all[mc] ?? []);
}

async function forgePick(mc: string): Promise<string | undefined> {
  const builds = await forgeVersions(mc);
  const { promos } = await fetchCached<{ promos: Record<string, string> }>('forge-promos', `${FORGE_FILES}/promotions_slim.json`);
  const wanted = promos[`${mc}-recommended`] ?? promos[`${mc}-latest`];
  return builds.find((b) => b === `${mc}-${wanted}` || b.startsWith(`${mc}-${wanted}-`)) ?? builds.at(-1);
}

/** NeoForge drops the leading "1." of old versions: 1.21.1 is 21.1.x, while 26.1 is 26.1.0.x. */
export function neoForgePrefix(mc: string): string | undefined {
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(mc);
  if (!match) return undefined;
  const [, major = '', minor = '', patch = '0'] = match;
  return major === '1' ? `${minor}.${patch}.` : `${major}.${minor}.${patch}.`;
}

async function neoForgeVersions(mc: string): Promise<string[]> {
  // The first NeoForge builds were still published as "forge".
  if (mc === '1.20.1') {
    const { versions } = await fetchCached<{ versions: string[] }>('neoforge-legacy', `${NEO_API}/forge`);
    return versions.filter((v) => v.startsWith('1.20.1-'));
  }
  const prefix = neoForgePrefix(mc);
  if (!prefix) return [];
  const { versions } = await fetchCached<{ versions: string[] }>('neoforge-versions', `${NEO_API}/neoforge`);
  return versions.filter((v) => v.startsWith(prefix) && !v.includes('+'));
}

export async function loaderSupports(loader: Loader, mc: string): Promise<boolean> {
  if (loader === 'vanilla') return true;
  const list = { fabric: fabricVersions, forge: forgeVersions, neoforge: neoForgeVersions }[loader];
  return (await list(mc)).length > 0;
}

/** The build a new instance gets when nobody asks for a particular one. */
export async function pickLoaderVersion(loader: Loader, mc: string): Promise<string | undefined> {
  const pick =
    loader === 'vanilla' ? undefined
    : loader === 'fabric' ? (await fabricVersions(mc))[0]
    : loader === 'forge' ? await forgePick(mc)
    : newestStable(await neoForgeVersions(mc));
  if (!pick && loader !== 'vanilla') throw new Error(`There is no ${loader} build for Minecraft ${mc}.`);
  return pick;
}

/** Modpacks name Forge builds without the Minecraft version in front. */
export async function fullLoaderVersion(loader: Loader, mc: string, version: string): Promise<string> {
  if (loader === 'forge' && !version.startsWith(`${mc}-`)) {
    const builds = await forgeVersions(mc);
    const wanted = `${mc}-${version}`;
    return builds.find((b) => b === wanted || b.startsWith(`${wanted}-`)) ?? wanted;
  }
  return loader === 'neoforge' && mc === '1.20.1' && !version.startsWith('1.20.1-') ? `1.20.1-${version}` : version;
}

const fabricId = (mc: string, version: string) => `fabric-loader-${version}-${mc}`;

/** Fabric only needs a version file. Returns the id to launch. */
export async function installFabric(mc: string, version: string, signal?: AbortSignal): Promise<string> {
  const id = fabricId(mc, version);
  if (!(await exists(paths.versionJson(id)))) {
    await saveVersionJson(await fetchJson<VersionJson>(`${FABRIC}/loader/${mc}/${version}/profile/json`, { signal }));
  }
  return id;
}

/** The same for a server, whose main class and libraries differ. */
export async function installFabricServer(mc: string, version: string, signal?: AbortSignal): Promise<VersionJson> {
  const id = `${fabricId(mc, version)}-server`;
  const saved = await readJson<VersionJson>(paths.versionJson(id));
  if (saved) return saved;
  const json = { ...(await fetchJson<VersionJson>(`${FABRIC}/loader/${mc}/${version}/server/json`, { signal })), id };
  await saveVersionJson(json);
  return json;
}

const indexFile = () => join(paths.versions, 'installed-loaders.json');

/** The version id a Forge or NeoForge build was installed as, if it is complete. */
export async function installedForge(loader: 'forge' | 'neoforge', version: string): Promise<string | undefined> {
  const id = (await readJson<Record<string, string>>(indexFile()))?.[`${loader}:${version}`];
  return id && (await exists(paths.versionJson(id))) ? id : undefined;
}

/** The version id an instance launches with. Nothing when its loader isn't installed yet. */
export async function installedId({ mc, loader, loaderVersion }: Pick<Instance, 'mc' | 'loader' | 'loaderVersion'>): Promise<string | undefined> {
  if (loader === 'vanilla') return mc;
  if (!loaderVersion) return undefined;
  return loader === 'fabric' ? fabricId(mc, loaderVersion) : installedForge(loader, loaderVersion);
}

function installerUrl(loader: 'forge' | 'neoforge', version: string): string {
  if (loader === 'forge') return `${FORGE_MAVEN}/${version}/forge-${version}-installer.jar`;
  const name = version.startsWith('1.20.1-') ? 'forge' : 'neoforge';
  return `${NEO_MAVEN}/${name}/${version}/${name}-${version}-installer.jar`;
}

interface LegacyProfile {
  install?: { path: string; filePath: string };
  versionInfo?: VersionJson;
}

const readProfile = async (zip: Archive) => JSON.parse((await zip.read('install_profile.json')).toString('utf8')) as LegacyProfile;

/** Unpacks a build from before the installer could run without a window. Returns its version id, or nothing for a newer build. */
async function unpackLegacy(zip: Archive, version: string): Promise<{ id: string; universal: string } | undefined> {
  const { install, versionInfo: json } = await readProfile(zip);
  if (!install || !json) return undefined;
  const universal = joinInside(paths.libraries, mavenPath(install.path));
  await zip.extract(install.filePath, universal);
  json.inheritsFrom ??= version.split('-')[0];
  // The universal jar was just unpacked, so there is nothing to download for it.
  json.libraries = json.libraries.map((l) =>
    l.name === install.path ? { ...l, downloads: { artifact: { path: mavenPath(l.name), url: '' } } } : l,
  );
  await saveVersionJson(json);
  return { id: json.id, universal };
}

/** Runs the loader's own installer, or unpacks it by hand for builds too old to run without a window. */
export async function installForge(
  loader: 'forge' | 'neoforge',
  version: string,
  java: string,
  options: { signal?: AbortSignal; onLine?: (line: string) => void } = {},
): Promise<string> {
  const { signal, onLine } = options;
  const jar = join(paths.cache, `${loader}-${version}-installer.jar`);
  await ensureFiles([{ urls: [installerUrl(loader, version)], path: jar }], { signal });
  const zip = await openZip(jar);
  let id: string;
  try {
    const legacy = await unpackLegacy(zip, version);
    if (legacy) id = legacy.id;
    else {
      id = (JSON.parse((await zip.read('version.json')).toString('utf8')) as VersionJson).id;
      // The installer refuses to work in a folder the official launcher has never opened.
      const profiles = join(paths.root, 'launcher_profiles.json');
      if (!(await exists(profiles))) await writeJson(profiles, { profiles: {} });
      const work = join(paths.cache, 'installer');
      await mkdir(work, { recursive: true });
      await runInstaller(jar, java, ['--installClient', paths.root], work, signal, onLine);
      if (!(await exists(paths.versionJson(id)))) throw new Error('The installer finished without installing anything.');
    }
  } finally {
    zip.close();
  }
  await writeJson(indexFile(), { ...(await readJson<Record<string, string>>(indexFile())), [`${loader}:${version}`]: id });
  await rm(jar, { force: true });
  return id;
}

/** How a Forge server starts. */
export interface ForgeServer {
  version: string;
  /** An old build: the version file that lists its libraries, and the class to start. */
  legacy?: { id: string; main: string };
  /** A newer build: what Java gets to start what Forge's installer put in the server's folder. */
  args?: string[];
}

/** Where Forge's installer writes down what starts the server. The builds for 1.17 and newer have a file with arguments, older ones a jar. */
async function forgeStart(version: string, dir: string): Promise<string[] | undefined> {
  const list = `libraries/net/minecraftforge/forge/${version}/${process.platform === 'win32' ? 'win' : 'unix'}_args.txt`;
  if (await exists(join(dir, list))) return [`@${list}`];
  for (const end of ['-shim', '', '-universal']) {
    const jar = `forge-${version}${end}.jar`;
    if (await exists(join(dir, jar))) return ['-jar', jar];
  }
  return undefined;
}

/** Whether what a server starts from is still there. */
export async function forgeServerReady(known: ForgeServer | undefined, version: string, dir: string): Promise<boolean> {
  if (known?.version !== version) return false;
  return known.legacy ? exists(paths.versionJson(known.legacy.id)) : !!(await forgeStart(version, dir));
}

/** Installs Forge for a server. An old build goes into the shared libraries, a newer one into the server's own folder. */
export async function installForgeServer(version: string, java: string, dir: string, signal?: AbortSignal): Promise<ForgeServer> {
  const jar = join(paths.cache, `forge-${version}-server-installer.jar`);
  await ensureFiles([{ urls: [installerUrl('forge', version)], path: jar }], { signal });
  const zip = await openZip(jar);
  try {
    const legacy = await unpackLegacy(zip, version);
    if (legacy) return { version, legacy: { id: legacy.id, main: await mainClass(legacy.universal) } };
    await runInstaller(jar, java, ['--installServer'], dir, signal);
    const args = await forgeStart(version, dir);
    if (!args) throw new Error("Forge's installer finished without installing a server.");
    await rm(join(dir, `${basename(jar)}.log`), { force: true });
    return { version, args };
  } finally {
    zip.close();
    await rm(jar, { force: true });
  }
}

/** The class a jar starts with. Its manifest breaks long lines, and goes on after a space. */
async function mainClass(jar: string): Promise<string> {
  const zip = await openZip(jar);
  try {
    const manifest = (await zip.read('META-INF/MANIFEST.MF')).toString('utf8').replace(/\r?\n /g, '');
    const name = /^Main-Class: *(\S+)/m.exec(manifest)?.[1];
    if (!name) throw new Error("This Forge build doesn't say how its server starts.");
    return name;
  } finally {
    zip.close();
  }
}

async function runInstaller(jar: string, java: string, args: string[], cwd: string, signal?: AbortSignal, onLine?: (line: string) => void) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(java, ['-Djava.awt.headless=true', '-jar', jar, ...args], {
      cwd,
      env: javaEnv(),
      signal,
      windowsHide: true,
    });
    let tail: string[] = [];
    const read = (chunk: Buffer) => {
      const lines = chunk.toString('utf8').split(/\r?\n/).filter((l) => l.trim());
      tail = [...tail, ...lines].slice(-8);
      if (lines.length) onLine?.(lines.at(-1)!);
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('error', (error) => reject(signal?.aborted ? signal.reason : error));
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(signal?.aborted ? signal.reason : new Error(`The loader's installer failed. ${tail.join(' ')}`)),
    );
  });
}

