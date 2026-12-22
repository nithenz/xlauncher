import { execFile } from 'node:child_process';
import { readdir, realpath, stat } from 'node:fs/promises';
import os from 'node:os';
import { join, posix, win32 } from 'node:path';
import { promisify } from 'node:util';
import { eachLimit } from './files';
import { host, type Os } from './platform';

/** What the search has to know about a computer. */
export interface Machine {
  os: Os;
  home: string;
  env: NodeJS.ProcessEnv;
}

/** A folder and the names to go through in it, one per level. A name can end in a star. */
export type Place = [folder: string, ...names: string[]];

/** Where a Java home sits in the folder it was installed to. */
export const HOMES = ['', 'Contents/Home', 'jre.bundle/Contents/Home', 'libexec/openjdk.jdk/Contents/Home', 'libexec'];

const exec = promisify(execFile);
const isFile = (path: string) => stat(path).then((s) => s.isFile(), () => false);

/** On a Mac this is always there. Without Java it only asks people to install some. */
const isStandIn = (path: string, system: Os) => system === 'osx' && path === '/usr/bin/java';

/** The folders Java usually gets installed to, by its installers and by the tools that download it. */
export function javaPlaces({ os: system, home, env }: Machine): Place[] {
  const { join, isAbsolute } = system === 'windows' ? win32 : posix;
  const from = (variable: string, otherwise: string) => {
    const value = env[variable];
    return value && isAbsolute(value) ? value : otherwise;
  };
  const local = from('LOCALAPPDATA', join(home, 'AppData/Local'));
  const data = system === 'windows' ? local : from('XDG_DATA_HOME', join(home, '.local/share'));
  const gradle = join(from('GRADLE_USER_HOME', join(home, '.gradle')), 'jdks');
  const places: Place[] = [
    [join(from('SDKMAN_DIR', join(home, '.sdkman')), 'candidates/java'), '*'],
    [join(home, '.jdks'), '*'],
    [gradle, '*'],
    [gradle, '*', '*'],
    [join(from('MISE_DATA_DIR', join(data, 'mise')), 'installs/java'), '*'],
    [join(from('ASDF_DATA_DIR', join(home, '.asdf')), 'installs/java'), '*'],
    ...['JAVA_HOME', 'JDK_HOME', 'JRE_HOME'].map((name): Place => [from(name, '')]).filter(([folder]) => folder),
  ];

  // The official launcher keeps each Java in runtime/<name>/<system>/<name>.
  const official = (folder: string): Place => [join(folder, 'runtime'), '*', '*', '*'];
  if (system === 'osx') {
    places.push(
      ['/Library/Java/JavaVirtualMachines', '*'],
      [join(home, 'Library/Java/JavaVirtualMachines'), '*'],
      ['/opt/homebrew/opt', 'openjdk*'],
      ['/usr/local/opt', 'openjdk*'],
      ['/Library/Internet Plug-Ins/JavaAppletPlugin.plugin'],
      official(join(home, 'Library/Application Support/minecraft')),
    );
  } else if (system === 'linux') {
    places.push(
      ...['/usr/lib/jvm', '/usr/lib64/jvm', '/usr/lib32/jvm', '/usr/java', '/opt', '/opt/java', '/opt/jdk', '/opt/jdks'].map((folder): Place => [folder, '*']),
      official(join(home, '.minecraft')),
    );
  } else {
    const programs = [from('ProgramFiles', 'C:\\Program Files'), from('ProgramFiles(x86)', 'C:\\Program Files (x86)'), join(local, 'Programs')];
    for (const folder of programs) {
      for (const maker of ['Java', 'Eclipse Adoptium', 'Eclipse Foundation', 'AdoptOpenJDK', 'Amazon Corretto', 'BellSoft', 'Semeru', 'Zulu']) {
        places.push([join(folder, maker), '*']);
      }
      places.push([join(folder, 'Microsoft'), 'jdk*'], official(join(folder, 'Minecraft Launcher')));
    }
    places.push(
      official(join(from('APPDATA', join(home, 'AppData/Roaming')), '.minecraft')),
      official(join(local, 'Packages/Microsoft.4297127D64EC6_8wekyb3d8bbwe/LocalCache/Local')),
    );
  }
  return places;
}

async function foldersAt([folder, name, ...rest]: Place): Promise<string[]> {
  if (name === undefined) return [folder];
  const start = name.replace('*', '');
  const names = (await readdir(folder).catch(() => [])).filter((n) => n.startsWith(start));
  return (await Promise.all(names.map((n) => foldersAt([join(folder, n), ...rest])))).flat();
}

/** The Java homes in what "reg query" prints. Every maker has its own name for the value. */
export const homesInRegistry = (output: string) =>
  [...output.matchAll(/^\s+(?:JavaHome|InstallationPath|Path)\s+REG_(?:EXPAND_)?SZ\s+(\S.*?)\s*$/gim)].map((m) => m[1]!);

/** Windows installers write down where they put Java, which also finds the ones in unusual folders. */
async function registryHomes(env: NodeJS.ProcessEnv): Promise<string[]> {
  const reg = win32.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
  const makers = ['JavaSoft', 'AdoptOpenJDK', 'Eclipse Adoptium', 'Eclipse Foundation', 'Semeru', 'Microsoft\\JDK', 'Azul Systems\\Zulu', 'BellSoft\\Liberica'];
  // 32-bit programs have their own part of HKLM. HKCU holds what was installed for this person only.
  const queries = makers.flatMap((maker) => [['HKLM', '64'], ['HKLM', '32'], ['HKCU', '64']].map(([hive, view]) =>
    ['query', `${hive}\\SOFTWARE\\${maker}`, '/s', `/reg:${view}`]));
  const homes: string[] = [];
  await eachLimit(queries, 6, async (query) => {
    // It fails for a maker that isn't there, which is most of them.
    const output = await exec(reg, query, { timeout: 5000, windowsHide: true }).then((r) => r.stdout, () => '');
    homes.push(...homesInRegistry(output));
  });
  return homes;
}

/** The Java programs in these places. The same Java can be in the list more than once. */
export async function programsAt(places: Place[], system: Os): Promise<string[]> {
  const folders = (await Promise.all(places.map(foldersAt))).flat();
  const program = system === 'windows' ? 'bin/javaw.exe' : 'bin/java';
  const found = await Promise.all(folders.map(async (folder) => {
    for (const home of HOMES) {
      const path = join(folder, home, program);
      if (!isStandIn(path, system) && (await isFile(path))) return path;
    }
    return undefined;
  }));
  return [...new Set(found.filter((path) => path !== undefined))];
}

/** The programs a terminal would find. Links are followed, because they can point to another version tomorrow. */
export async function programsOnPath({ os: system, env }: Machine): Promise<string[]> {
  const { delimiter, isAbsolute, join } = system === 'windows' ? win32 : posix;
  const list = Object.entries(env).find(([name]) => name.toUpperCase() === 'PATH')?.[1] ?? '';
  const programs = list.split(delimiter).filter(isAbsolute).map((folder) => join(folder, system === 'windows' ? 'javaw.exe' : 'java'));
  const found = await Promise.all(programs.map(async (path) => {
    if (isStandIn(path, system) || !(await isFile(path))) return undefined;
    return realpath(path).catch(() => undefined);
  }));
  return [...new Set(found.filter((path) => path !== undefined))];
}

/** Every program on this computer that looks like Java. */
export async function javaPrograms(machine: Machine = { os: host.os, home: os.homedir(), env: process.env }): Promise<string[]> {
  const registry = machine.os === 'windows' ? await registryHomes(machine.env) : [];
  const places: Place[] = [...javaPlaces(machine), ...registry.map((home): Place => [home])];
  const [installed, onPath] = await Promise.all([programsAt(places, machine.os), programsOnPath(machine)]);
  return [...new Set([...installed, ...onPath])];
}
