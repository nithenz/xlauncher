import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readlink, realpath, rm, stat, symlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { JAVA_RECHECK, type Runtime, type RuntimeDetails } from '@shared/types';
import { eachLimit, exists, folderSize, joinInside, readJson, writeJson } from './files';
import { fetchCached, fetchJson, type RemoteFile } from './http';
import { HOMES, javaPrograms } from './java-places';
import { runsOnArm, type VersionJson } from './meta';
import { paths } from './paths';
import { compareVersions, host, type Target } from './platform';

const RUNTIMES =
  'https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json';

type RuntimeList = Record<string, Record<string, { manifest: { url: string; sha1: string }; version: { name: string } }[]>>;
interface RuntimeManifest {
  files: Record<
    string,
    | { type: 'directory' }
    | { type: 'link'; target: string }
    | { type: 'file'; executable: boolean; downloads: { raw: { url: string; sha1: string; size: number } } }
  >;
}
interface Marker {
  component: string;
  major: number;
  build: string;
  arch: string;
  java: string;
}
/** A Java that was already on this computer, with what tells whether it has changed since it was asked about itself. */
interface Sighting {
  path: string;
  major: number;
  build: string;
  arch: Target['arch'];
  /** The path with every link followed. */
  real: string;
  modified: number;
  size: number;
}

const exec = promisify(execFile);

/** Every Java reads these, so a leftover one could overrule the memory set here or keep the game from starting. */
const MEDDLERS = ['JAVA_TOOL_OPTIONS', '_JAVA_OPTIONS', 'JDK_JAVA_OPTIONS'];
export const meddlers = (env = process.env) => Object.keys(env).filter((name) => MEDDLERS.includes(name.toUpperCase()));
export function javaEnv(env = process.env): NodeJS.ProcessEnv {
  const skip = meddlers(env);
  return Object.fromEntries(Object.entries(env).filter(([name]) => !skip.includes(name)));
}

/** Why Java didn't start, in words that say what to do about it. */
export function startProblem(error: NodeJS.ErrnoException): string {
  const intel = process.platform === 'darwin' && process.arch === 'arm64' && (error.errno === -86 || /Unknown system error -86|EBADARCH/.test(error.message));
  return intel
    ? 'This Minecraft version only runs on Intel Java, which needs Rosetta. Run "softwareupdate --install-rosetta" in Terminal, then try again.'
    : `Couldn't start Java: ${error.message}`;
}

const runtimeList = () => fetchCached<RuntimeList>('java-runtimes', RUNTIMES, 6 * 3600_000);

const platformKey = ({ os, arch }: Target) =>
  os === 'osx' ? (arch === 'arm64' ? 'mac-os-arm64' : 'mac-os')
  : os === 'windows' ? `windows-${arch}`
  : arch === 'x86' ? 'linux-i386' : arch === 'arm64' ? 'linux-arm64' : 'linux';

const javaIn = (os: Target['os']) =>
  os === 'osx' ? 'jre.bundle/Contents/Home/bin/java' : os === 'windows' ? 'bin/javaw.exe' : 'bin/java';

export const javaNeeds = (version: VersionJson) =>
  version.javaVersion ?? { component: 'jre-legacy', majorVersion: 8 };

/** ARM machines run the Intel build of a version when there is no ARM one (Rosetta on a Mac). */
export async function targetFor(version: VersionJson): Promise<Target> {
  if (host.arch !== 'arm64') return host;
  const intel: Target = { ...host, arch: 'x64' };
  if (!runsOnArm(version, host.os)) return intel;
  if (host.os === 'linux') return host;
  const list = await runtimeList().catch(() => undefined);
  // Without the list nothing can be downloaded anyway, and a Java from this computer is most likely an ARM one.
  return !list || list[platformKey(host)]?.[javaNeeds(version).component]?.length ? host : intel;
}

const folderFor = (component: string, target: Target) => join(paths.runtimes, `${component}-${platformKey(target)}`);

async function managedRuntime(folder: string): Promise<Runtime | undefined> {
  const marker = await readJson<Marker>(join(folder, '.xlauncher.json'));
  if (!marker || !(await exists(join(folder, marker.java)))) return undefined;
  return {
    id: folder.slice(paths.runtimes.length + 1),
    major: marker.major,
    build: marker.build,
    arch: marker.arch,
    managed: true,
    path: join(folder, marker.java),
  };
}

const customFile = () => join(paths.runtimes, 'custom.json');
export const customRuntimes = async () => (await readJson<Runtime[]>(customFile())) ?? [];

export async function listRuntimes(): Promise<Runtime[]> {
  const folders = await readdir(paths.runtimes, { withFileTypes: true }).catch(() => []);
  const managed = await Promise.all(
    folders.filter((f) => f.isDirectory()).map((f) => managedRuntime(join(paths.runtimes, f.name))),
  );
  const own = [...managed.filter((r) => r !== undefined), ...(await customRuntimes())];
  const taken = await Promise.all(own.map((r) => realpath(r.path).then(installFolder, () => '')));
  const found = (await sightings()).filter((s) => !taken.includes(installFolder(s.real))).map(asRuntime);
  const there = await Promise.all(found.map((r) => exists(r.path)));
  const rank = (r: Runtime) => (r.managed ? 0 : r.found ? 2 : 1);
  return [...own, ...found.filter((_, i) => there[i])].sort((a, b) => b.major - a.major || rank(a) - rank(b));
}

const archName = (raw: string): Target['arch'] =>
  /aarch64|arm64/.test(raw) ? 'arm64' : /64/.test(raw) ? 'x64' : 'x86';

/** Asks a Java program about itself. Returns a way to read its properties, or nothing when it is not Java. */
async function askJava(java: string): Promise<((key: string) => string | undefined) | undefined> {
  try {
    const { stderr } = await exec(java.replace(/javaw\.exe$/i, 'java.exe'), ['-XshowSettings:properties', '-version'], {
      timeout: 15_000,
      env: javaEnv(),
      windowsHide: true,
    });
    const read = (key: string) => new RegExp(`^\\s*${key.replaceAll('.', '\\.')} = (.+)$`, 'm').exec(stderr)?.[1]?.trim();
    return read('java.version') ? read : undefined;
  } catch {
    return undefined;
  }
}

async function probeJava(java: string): Promise<(Pick<Sighting, 'major' | 'build' | 'arch'> & { home?: string }) | undefined> {
  const read = await askJava(java);
  const build = read?.('java.version');
  if (!read || !build) return undefined;
  const major = Number(/^1\.(\d+)/.exec(build)?.[1] ?? /^(\d+)/.exec(build)?.[1]);
  return major ? { major, build, arch: archName(read('os.arch') ?? ''), home: read('java.home') } : undefined;
}

const foundFile = () => join(paths.cache, 'java-found.json');

/** The folder a Java is installed in. Java 8 has the program twice, and the second one is in a jre folder. */
function installFolder(real: string): string {
  const home = dirname(dirname(real));
  return basename(home) === 'jre' ? dirname(home) : home;
}

const idFor = (kind: 'custom' | 'found', path: string) => `${kind}-${createHash('sha1').update(path).digest('hex').slice(0, 10)}`;
const asRuntime = ({ path, major, build, arch }: Sighting): Runtime => ({ id: idFor('found', path), major, build, arch, managed: false, found: true, path });

/** What the last search found, each Java once. */
async function sightings(): Promise<Sighting[]> {
  const all = (await readJson<Sighting[]>(foundFile())) ?? [];
  // Links such as "openjdk@21" stay the same when Java is updated. Ones without the version can become another Java.
  const vague = (s: Sighting) => Number(!new RegExp(`(^|\\D)${s.major}(\\D|$)`).test(s.path));
  all.sort((a, b) => vague(a) - vague(b) || a.path.length - b.path.length || (a.path < b.path ? -1 : 1));
  return [...new Map(all.toReversed().map((s) => [installFolder(s.real), s])).values()];
}

async function look(path: string, known: Sighting[]): Promise<Sighting | undefined> {
  const stateOf = async (file: string) => {
    const [real, { mtimeMs, size }] = await Promise.all([realpath(file), stat(file)]);
    return { real, modified: mtimeMs, size };
  };
  try {
    const state = await stateOf(path);
    const before = known.find((s) => s.path === path && s.real === state.real && s.modified === state.modified && s.size === state.size);
    if (before) return before;
    const info = await probeJava(path);
    if (!info) return undefined;
    const { home, ...facts } = info;
    // Version managers put a script on the PATH that starts whichever Java is current. Java itself knows where it is.
    const itself = home && join(home, 'bin', basename(path));
    const actual = itself && (await stateOf(itself).catch(() => undefined));
    if (actual && installFolder(actual.real) !== installFolder(state.real)) return { path: itself, ...facts, ...actual };
    return { path, ...facts, ...state };
  } catch {
    return undefined;
  }
}

/** Asks every Java program about itself, except the ones that haven't changed since the last time. */
export async function lookAt(programs: string[]): Promise<void> {
  const known = (await readJson<Sighting[]>(foundFile())) ?? [];
  const seen = new Map<string, Sighting>();
  await eachLimit(programs, 4, async (path) => {
    const sighting = await look(path, known);
    if (sighting) seen.set(sighting.path, sighting);
  });
  await writeJson(foundFile(), [...seen.values()]);
}

let searching: Promise<void> | undefined;
/** Looks for Java on this computer, unless that was done moments ago, and lists all there is. */
export async function findRuntimes(force = false): Promise<Runtime[]> {
  // Every search writes the file, so its age also counts from before a restart.
  const age = await stat(foundFile()).then((s) => Date.now() - s.mtimeMs, () => Infinity);
  if (force || age >= JAVA_RECHECK) {
    searching ??= javaPrograms().then(lookAt).finally(() => (searching = undefined));
    await searching;
  }
  return listRuntimes();
}

export async function getRuntime(id: string): Promise<Runtime> {
  const runtime = (await listRuntimes()).find((r) => r.id === id);
  if (!runtime) throw new Error('That Java runtime is gone.');
  return runtime;
}

export async function runtimeDetails(id: string): Promise<RuntimeDetails> {
  const { path, managed } = await getRuntime(id);
  const folder = join(paths.runtimes, id);
  const [read, marker, size] = await Promise.all([
    askJava(path),
    managed ? readJson<Marker>(join(folder, '.xlauncher.json')) : undefined,
    // Someone's own Java can sit in a folder with much more in it, such as /usr.
    managed ? folderSize(folder) : undefined,
  ]);
  return {
    runs: !!read,
    home: read?.('java.home') ?? dirname(dirname(path)),
    fullVersion: read?.('java.runtime.version'),
    vendor: read?.('java.vendor'),
    vm: read?.('java.vm.name'),
    component: marker?.component,
    size,
  };
}

export async function addCustomRuntime(picked: string): Promise<Runtime> {
  const names = host.os === 'windows' ? ['bin/javaw.exe', 'javaw.exe'] : ['bin/java', 'java'];
  const candidates = [...HOMES, 'jre'].flatMap((folder) => names.map((name) => join(picked, folder, name)));
  if ((await stat(picked).catch(() => undefined))?.isFile()) candidates.unshift(picked);
  for (const path of candidates) {
    if (!(await stat(path).then((s) => s.isFile(), () => false))) continue;
    const info = await probeJava(path);
    if (!info) continue;
    const { major, build, arch } = info;
    const install = installFolder(await realpath(path));
    // An instance may be using it already, so one that was found before stays the same runtime.
    const twin = (await sightings()).find((s) => installFolder(s.real) === install);
    const known = twin && asRuntime(twin);
    const runtime: Runtime = { id: known?.id ?? idFor('custom', path), major, build, arch, managed: false, path: known?.path ?? path };
    await writeJson(customFile(), [...(await customRuntimes()).filter((r) => r.id !== runtime.id), runtime]);
    return runtime;
  }
  throw new Error('There is no working Java in that folder.');
}

export async function removeRuntime(id: string): Promise<void> {
  const custom = await customRuntimes();
  if (custom.some((r) => r.id === id)) return writeJson(customFile(), custom.filter((r) => r.id !== id));
  const known = (await listRuntimes()).find((r) => r.id === id && r.managed);
  if (known) await rm(join(paths.runtimes, known.id), { recursive: true, force: true });
}

export interface RuntimePlan {
  major: number;
  build: string;
  files: RemoteFile[];
  /** Whether it is a Java from this computer that stands in for Mojang's. */
  standIn?: boolean;
  /** Finishes the install once the files are there and returns the path to Java. */
  finish(): Promise<string>;
}

const ready = (r: Runtime): RuntimePlan => ({ major: r.major, build: r.build, files: [], finish: async () => r.path });

/** A Java from this computer that can run a version, for when Mojang's can't be downloaded. */
export async function planStandIn(version: VersionJson, target: Target): Promise<RuntimePlan | undefined> {
  const fits = (r: Runtime) => r.major === javaNeeds(version).majorVersion && r.arch === target.arch;
  const number = (r: Runtime) => r.build.replace('_', '.');
  const newest = (all: Runtime[]) => all.filter((r) => r.found && fits(r)).sort((a, b) => compareVersions(number(b), number(a)))[0];
  const added = (await customRuntimes()).find(fits);
  const known = added && (await exists(added.path)) ? added : newest(await listRuntimes());
  // Looking through the computer is the last resort. Without a Java the launch fails.
  const pick = known ?? newest(await findRuntimes(true));
  return pick && { ...ready(pick), standIn: true };
}

/** Works out what is needed to run a version. An installed runtime needs no files. */
export async function planRuntime(
  version: VersionJson,
  target: Target,
  choice: string,
  signal?: AbortSignal,
): Promise<RuntimePlan> {
  if (choice !== 'auto') {
    const chosen = (await listRuntimes()).find((r) => r.id === choice) ?? (await findRuntimes(true)).find((r) => r.id === choice);
    if (!chosen) throw new Error('The Java runtime picked for this instance is gone. Choose another one in Options.');
    return ready(chosen);
  }

  const { component, majorVersion } = javaNeeds(version);
  const folder = folderFor(component, target);
  const installed = await managedRuntime(folder);
  if (installed) return ready(installed);

  const entry = await runtimeList().then((l) => l[platformKey(target)]?.[component]?.[0], () => undefined);
  // The list can be a copy from earlier, so having it doesn't mean that Mojang can be reached.
  const manifest = entry && (await fetchJson<RuntimeManifest>(entry.manifest.url, { signal }).catch(() => undefined));
  signal?.throwIfAborted();
  if (!manifest) {
    const standIn = await planStandIn(version, target);
    if (standIn) return standIn;
    throw new Error(
      `Couldn't get Java ${majorVersion} for this computer. Check your connection, or add a Java ${majorVersion} runtime in Settings.`,
    );
  }

  const { files } = manifest;
  const plan: RemoteFile[] = [];
  const links: { path: string; target: string }[] = [];
  for (const [name, item] of Object.entries(files)) {
    const path = joinInside(folder, name);
    if (item.type === 'link') links.push({ path, target: item.target });
    if (item.type === 'file') {
      const { url, sha1, size } = item.downloads.raw;
      plan.push({ urls: [url], path, sha1, size, executable: item.executable });
    }
  }
  return {
    major: majorVersion,
    build: entry.version.name,
    files: plan,
    async finish() {
      for (const link of links) {
        joinInside(folder, join(dirname(link.path).slice(folder.length + 1), link.target));
        await mkdir(dirname(link.path), { recursive: true });
        if ((await readlink(link.path).catch(() => '')) === link.target) continue;
        await rm(link.path, { force: true });
        await symlink(link.target, link.path);
      }
      const java = javaIn(target.os);
      const marker: Marker = { component, major: majorVersion, build: entry.version.name, arch: target.arch, java };
      await writeJson(join(folder, '.xlauncher.json'), marker);
      return join(folder, java);
    },
  };
}

export async function isRuntimeInstalled(version: VersionJson): Promise<boolean> {
  return !!(await managedRuntime(folderFor(javaNeeds(version).component, await targetFor(version))));
}
