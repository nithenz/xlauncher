import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readlink, rm, stat, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { Runtime, RuntimeDetails } from '@shared/types';
import { exists, folderSize, joinInside, readJson, writeJson } from './files';
import { fetchCached, fetchJson, type RemoteFile } from './http';
import { runsOnArm, type VersionJson } from './meta';
import { paths } from './paths';
import { host, type Target } from './platform';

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

const exec = promisify(execFile);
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
  const list = await runtimeList();
  return list[platformKey(host)]?.[javaNeeds(version).component]?.length ? host : intel;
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
  const all = [...managed.filter((r) => r !== undefined), ...(await customRuntimes())];
  return all.sort((a, b) => b.major - a.major || Number(b.managed) - Number(a.managed));
}

const archName = (raw: string): Target['arch'] =>
  /aarch64|arm64/.test(raw) ? 'arm64' : /64/.test(raw) ? 'x64' : 'x86';

/** Asks a Java program about itself. Returns a way to read its properties, or nothing when it is not Java. */
async function askJava(java: string): Promise<((key: string) => string | undefined) | undefined> {
  try {
    const { stderr } = await exec(java.replace(/javaw\.exe$/i, 'java.exe'), ['-XshowSettings:properties', '-version'], {
      timeout: 15_000,
    });
    const read = (key: string) => new RegExp(`^\\s*${key.replaceAll('.', '\\.')} = (.+)$`, 'm').exec(stderr)?.[1]?.trim();
    return read('java.version') ? read : undefined;
  } catch {
    return undefined;
  }
}

export async function probeJava(java: string): Promise<{ major: number; build: string; arch: Target['arch'] } | undefined> {
  const read = await askJava(java);
  const build = read?.('java.version');
  if (!read || !build) return undefined;
  const major = Number(/^1\.(\d+)/.exec(build)?.[1] ?? /^(\d+)/.exec(build)?.[1]);
  return major ? { major, build, arch: archName(read('os.arch') ?? '') } : undefined;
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
  const inside = ['', 'Contents/Home', 'jre.bundle/Contents/Home', 'libexec/openjdk.jdk/Contents/Home', 'libexec', 'jre'];
  const candidates = inside.flatMap((folder) => names.map((name) => join(picked, folder, name)));
  if ((await stat(picked).catch(() => undefined))?.isFile()) candidates.unshift(picked);
  for (const path of candidates) {
    if (!(await stat(path).then((s) => s.isFile(), () => false))) continue;
    const info = await probeJava(path);
    if (!info) continue;
    const id = `custom-${createHash('sha1').update(path).digest('hex').slice(0, 10)}`;
    const runtime: Runtime = { id, ...info, managed: false, path };
    await writeJson(customFile(), [...(await customRuntimes()).filter((r) => r.id !== id), runtime]);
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
  /** Finishes the install once the files are there and returns the path to Java. */
  finish(): Promise<string>;
}

/** Works out what is needed to run a version. An installed runtime needs no files. */
export async function planRuntime(
  version: VersionJson,
  target: Target,
  choice: string,
  signal?: AbortSignal,
): Promise<RuntimePlan> {
  const ready = (r: Runtime): RuntimePlan => ({ major: r.major, build: r.build, files: [], finish: async () => r.path });
  if (choice !== 'auto') {
    const chosen = (await listRuntimes()).find((r) => r.id === choice);
    if (!chosen) throw new Error('The Java runtime picked for this instance is gone. Choose another one in Options.');
    return ready(chosen);
  }

  const { component, majorVersion } = javaNeeds(version);
  const folder = folderFor(component, target);
  const installed = await managedRuntime(folder);
  if (installed) return ready(installed);

  const entry = await runtimeList().then((l) => l[platformKey(target)]?.[component]?.[0], () => undefined);
  if (!entry) {
    const own = (await customRuntimes()).find((r) => r.major === majorVersion && r.arch === target.arch);
    if (own) return ready(own);
    throw new Error(
      `Couldn't get Java ${majorVersion} for this computer. Check your connection, or add a Java ${majorVersion} runtime in Settings.`,
    );
  }

  const { files } = await fetchJson<RuntimeManifest>(entry.manifest.url, { signal });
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
