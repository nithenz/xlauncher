import { copyFile, link, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { CommandPart, Instance, LaunchStep, WindowSize } from '@shared/types';
import { exists, joinInside, readJson } from './files';
import { ensureFiles, type RemoteFile } from './http';
import { planRuntime, planStandIn, targetFor } from './java';
import { legacyFix, legacyFixOptions, swapsColors } from './legacyfix';
import { installedForge, installFabric, installForge, pickLoaderVersion } from './loaders';
import {
  assetIndex, assetObject, planAssets, planLibraries, resolveVersion,
  type Argument, type AssetIndex, type VersionJson,
} from './meta';
import { paths } from './paths';
import { allowed, compareVersions, type Target } from './platform';
import { openZip } from './zip';

export interface Player {
  name: string;
  uuid: string;
  token: string;
  xuid: string;
  clientId: string;
  /** No account: Minecraft runs in its own demo mode. */
  demo: boolean;
}

export interface QuickPlay {
  world?: string;
  server?: string;
}

export interface Prepared {
  version: VersionJson;
  target: Target;
  java: string;
  javaMajor: number;
  /** Whether that Java stands in for Mojang's, which couldn't be downloaded. */
  javaStandIn?: boolean;
  loaderVersion?: string;
  classpath: string[];
  nativesDir: string;
  assetsDir: string;
  /** The jar that puts the colors right, for a version that mixes them up on this computer. */
  colorFix?: string;
  /** Whether that jar is needed but couldn't be downloaded. */
  colorsMixedUp?: boolean;
}

export interface Progress {
  title: string;
  pct: number;
  step: LaunchStep['id'];
  steps: LaunchStep[];
}

const count = (n: number) => n.toLocaleString('en-US');

/** Downloads and checks everything an instance needs. */
export async function prepare(
  instance: Instance,
  gameDir: string,
  options: { signal: AbortSignal; verify: boolean; onProgress: (p: Progress) => void },
): Promise<Prepared> {
  const { signal, verify, onProgress } = options;
  const { mc, loader } = instance;
  const values: Record<LaunchStep['id'], string> = { client: 'checking', libraries: '', assets: '', runtime: '', loader: '' };
  const labels: [LaunchStep['id'], string][] = [
    ['client', 'Client jar'], ['libraries', 'Libraries'], ['assets', 'Assets'], ['runtime', 'Runtime'],
  ];
  if (loader === 'forge' || loader === 'neoforge') labels.push(['loader', loader === 'forge' ? 'Forge' : 'NeoForge']);
  let done = 0;
  let total = 1;
  let last = -1;
  const tell = (title: string, step: LaunchStep['id'], bytes = 0, force = false) => {
    const pct = Math.min(99, Math.max(0, Math.floor(((done + bytes) / total) * 99)));
    const now = Date.now();
    if (!force && now - last < 80) return;
    last = now;
    onProgress({ title, pct, step, steps: labels.map(([id, label]) => ({ id, label, value: values[id] })) });
  };

  tell('Reading version details', 'client', 0, true);
  const base = await resolveVersion(mc);
  const target = await targetFor(base);
  let loaderVersion = instance.loaderVersion;
  if (loader !== 'vanilla') loaderVersion ??= await pickLoaderVersion(loader, mc);
  signal.throwIfAborted();

  let id = mc;
  if (loader === 'fabric') id = await installFabric(mc, loaderVersion!, signal);
  const forge = loader === 'forge' || loader === 'neoforge' ? await installedForge(loader, loaderVersion!) : undefined;
  if (forge) id = forge;
  let version = id === mc ? base : await resolveVersion(id);

  let runtime = await planRuntime(version, target, instance.java, signal);
  const index = await assetIndex(version, signal);
  const client = version.downloads?.client;
  if (!client) throw new Error(`Mojang offers no client for Minecraft ${mc}.`);
  const clientFiles: RemoteFile[] = [
    { urls: [client.url], path: paths.versionJar(mc), sha1: client.sha1, size: client.size },
  ];
  const logging = version.logging?.client;
  if (logging) clientFiles.push({ urls: [logging.file.url], path: logConfig(logging.file.id), sha1: logging.file.sha1, size: logging.file.size });
  let libraries = planLibraries(version, target);
  const assets = planAssets(index);

  const size = (files: RemoteFile[]) => files.reduce((n, f) => n + (f.size ?? 0), 0);
  total = [clientFiles, libraries.files, assets, runtime.files].reduce((n, f) => n + size(f), 0) || 1;
  const javaName = `Java ${runtime.major}`;

  const run = async (step: LaunchStep['id'], title: string, files: RemoteFile[], finished?: string) => {
    const amount = new Set(files.map((f) => f.path)).size;
    values[step] = step === 'client' ? 'checking' : `0 / ${count(amount)}`;
    tell(title, step, 0, true);
    await ensureFiles(files, {
      signal,
      verify,
      onProgress: (n, bytes) => {
        if (step !== 'client') values[step] = `${count(n)} / ${count(amount)}`;
        tell(title, step, bytes);
      },
    });
    values[step] = finished ?? `${count(amount)} / ${count(amount)}`;
    done += size(files);
    tell(title, step, 0, true);
  };

  await run('client', 'Getting the client jar', clientFiles, 'ok');
  await run('libraries', 'Getting libraries', libraries.files);
  await run('assets', 'Getting assets', assets);
  const colorFix = swapsColors(base) ? legacyFix() : undefined;
  // The game can be played without it, so this never stops a launch.
  const colorsFixed = !!colorFix && (await ensureFiles([colorFix], { signal, verify }).then(() => true, () => false));
  signal.throwIfAborted();
  try {
    await run('runtime', runtime.files.length ? `Getting ${javaName}` : `Checking ${javaName}`, runtime.files, javaName);
  } catch (error) {
    signal.throwIfAborted();
    const standIn = await planStandIn(version, target);
    if (!standIn) throw error;
    runtime = standIn;
    values.runtime = javaName;
  }
  const java = await runtime.finish();

  if ((loader === 'forge' || loader === 'neoforge') && !forge) {
    const name = loader === 'forge' ? 'Forge' : 'NeoForge';
    values.loader = 'installing';
    tell(`Installing ${name}. This takes a minute the first time`, 'loader', 0, true);
    id = await installForge(loader, loaderVersion!, java, { signal });
    version = await resolveVersion(id);
    libraries = planLibraries(version, target);
    await ensureFiles(libraries.files, { signal, verify: true });
  }
  if (labels.length > 4) values.loader = 'ok';

  // The loader finds the game through a jar named after its own version, as in Mojang's launcher.
  if (id !== mc && !(await exists(paths.versionJar(id)))) {
    await link(paths.versionJar(mc), paths.versionJar(id)).catch(() => copyFile(paths.versionJar(mc), paths.versionJar(id)));
  }
  const nativesDir = join(paths.natives, `${id}-${target.arch}`);
  await unpackNatives(libraries.natives, nativesDir);
  const assetsDir = await legacyAssets(version, index, gameDir);
  signal.throwIfAborted();
  tell(`Starting ${javaName}`, 'runtime', 0, true);
  return {
    version, target, java, javaMajor: runtime.major, javaStandIn: runtime.standIn, loaderVersion, nativesDir, assetsDir,
    colorFix: colorsFixed ? colorFix.path : undefined,
    colorsMixedUp: !!colorFix && !colorsFixed,
    classpath: [...libraries.classpath, paths.versionJar(id)],
  };
}

const logConfig = (id: string) => join(paths.assets, 'log_configs', id);

async function unpackNatives(natives: { jar: string; exclude: string[] }[], dir: string) {
  // Newer versions unpack their own libraries and expect these folders to exist.
  await Promise.all(['java', 'jna', 'lwjgl', 'netty'].map((d) => mkdir(join(dir, d), { recursive: true })));
  for (const { jar, exclude } of natives) {
    const zip = await openZip(jar);
    try {
      for (const name of zip.names) {
        if (exclude.some((prefix) => name.startsWith(prefix))) continue;
        const to = joinInside(dir, name);
        if (!(await exists(to))) await zip.extract(name, to);
      }
    } finally {
      zip.close();
    }
  }
}

/** Versions before 1.7.3 look sounds and textures up by name instead of by hash. */
async function legacyAssets(version: VersionJson, index: AssetIndex, gameDir: string): Promise<string> {
  const dir = index.map_to_resources ? join(gameDir, 'resources') : join(paths.assets, 'virtual', version.assetIndex?.id ?? 'legacy');
  if (!index.virtual && !index.map_to_resources) return paths.assets;
  for (const [name, { hash }] of Object.entries(index.objects)) {
    const to = joinInside(dir, name);
    if (await exists(to)) continue;
    await mkdir(dirname(to), { recursive: true });
    await copyFile(assetObject(hash), to);
  }
  return dir;
}

/** Splits text the way a shell would, so quoted paths with spaces survive. */
export function splitArguments(text: string): string[] {
  return [...text.matchAll(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)].map(([part]) => part.replace(/"([^"]*)"|'([^']*)'/g, '$1$2'));
}

/** Stands in for the sign-in token. It isn't quoted, so a terminal that has the variable fills it in. */
export const TOKEN = '$auth_token';

/**
 * Writes a command the way it is typed in a terminal, with a line for the program and for each
 * parameter with its value. Joined with spaces, the lines can be pasted there.
 */
export function commandLines(program: string, args: string[], platform: NodeJS.Platform = process.platform): string[] {
  const quote = (part: string) => {
    const plain = part.replaceAll(TOKEN, 'token');
    if (platform !== 'win32') return /^[\w@%+=:,./-]+$/.test(plain) ? part : `'${part.replaceAll("'", `'\\''`)}'`;
    // Windows programs read a backslash as itself, except in front of a quote.
    return /^[\w@+=:,./\\-]+$/.test(plain) ? part : `"${part.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&')}"`;
  };
  return [[program], ...groupOptions(args)].map((option) => option.map(quote).join(' '));
}

/** Keeps each option together with its value. */
function groupOptions(args: string[]): string[][] {
  const options: string[][] = [];
  let takesValue = false;
  for (const arg of args) {
    const isValue: boolean = takesValue && !arg.startsWith('-');
    if (isValue) options.at(-1)!.push(arg);
    else options.push([arg]);
    // Java's own -X and -D settings are complete as they are. What follows them is the main class.
    takesValue = !isValue && /^(-cp|-classpath|-p|--[\w.-]+)$/.test(arg);
  }
  return options;
}

/** Options that add to each other instead of replacing the one before, and the paths that the game can't start without. */
const ADDS_UP = /^--(add-\w+|enable-native-access|patch-module|[\w-]+-path|tweakClass)(=|$)/;
/** Other names for the same setting. */
const SAME: Record<string, string> = { MaxHeapSize: '-Xmx', InitialHeapSize: '-Xms', ThreadStackSize: '-Xss' };

/** What an option sets, whatever its value: -Xmx for -Xmx6G, -Dkey for -Dkey=value. Two options with the same key can't both apply. */
function optionKey(option: string[]): string {
  const [first = ''] = option;
  const flag = /^-XX:[+-]?(\w+)/.exec(first)?.[1];
  if (flag) return SAME[flag] ?? `-XX:${flag}`;
  const name = ADDS_UP.test(first) ? undefined : /^(--[^=]+|-D[^=]+|-X[a-zA-Z]+(:\w+(?==))?)/.exec(first)?.[0];
  return name ?? option.join(' ');
}

/** The value an option has in the end. */
export function optionValue(args: string[], name: string): string | undefined {
  const option = groupOptions(args).findLast((o) => optionKey(o) === name);
  return option && (option[1] ?? option[0]!.slice(name.length + 1));
}

/** Finds what has a short name in a line of a command: folders, and names that are already in it. A folder inside another one goes first. */
export function nameParts(line: string, names: [name: string, path?: string][], platform: NodeJS.Platform = process.platform): CommandPart[] {
  // The way commandLines writes them, so the parts still add up to the same command.
  const parts = names.map(([name, path]) => ({ name, path: platform === 'win32' ? path : path?.replaceAll("'", `'\\''`) }));
  const find = new RegExp(`(?<=^|[\\s=:;,'"])(${parts.map((p) => (p.path ?? p.name).replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')).join('|')})(?=$|[\\s:;,'"/\\\\])`);
  // Every second piece is one of them.
  return line.split(find).map((text, i) => (i % 2 ? parts.find((p) => (p.path ?? p.name) === text)! : text)).filter(Boolean);
}

export interface LaunchInput {
  prepared: Prepared;
  player: Player;
  gameDir: string;
  ram: number;
  jvmArgs: string;
  gameArgs: string;
  window: WindowSize;
  quickPlay: QuickPlay;
  launcherVersion: string;
}

export const supportsQuickPlay = (version: VersionJson) =>
  JSON.stringify(version.arguments?.game ?? []).includes('quickPlaySingleplayer');

/** The same question without a download: worlds have to show up at once, also offline. */
export async function canQuickPlay(mc: string): Promise<boolean> {
  const local = await readJson<VersionJson>(paths.versionJson(mc));
  if (local) return supportsQuickPlay(local);
  const week = /^(\d\d)w(\d\d)/.exec(mc);
  return week ? Number(week[1]! + week[2]!) >= 2314 : /^\d+\.\d/.test(mc) && compareVersions(mc, '1.20') >= 0;
}

export function buildArguments(input: LaunchInput): string[] {
  const { prepared, player, gameDir, quickPlay } = input;
  const { version, target } = prepared;
  const [width, height] = /^\d+x\d+$/.test(input.window) ? input.window.split('x') : [];
  const quick = supportsQuickPlay(version);
  const features = {
    is_demo_user: player.demo,
    has_custom_resolution: !!width,
    is_quick_play_singleplayer: quick && !!quickPlay.world,
    is_quick_play_multiplayer: quick && !!quickPlay.server,
  };
  const values: Record<string, string> = {
    auth_player_name: player.name,
    auth_uuid: player.uuid,
    auth_access_token: player.token,
    auth_session: `token:${player.token}:${player.uuid}`,
    auth_xuid: player.xuid,
    clientid: player.clientId,
    user_type: 'msa',
    user_properties: '{}',
    version_name: version.id,
    version_type: version.type ?? 'release',
    game_directory: gameDir,
    assets_root: paths.assets,
    game_assets: prepared.assetsDir,
    assets_index_name: version.assetIndex?.id ?? version.assets ?? 'legacy',
    natives_directory: prepared.nativesDir,
    library_directory: paths.libraries,
    classpath_separator: target.os === 'windows' ? ';' : ':',
    launcher_name: 'XLauncher',
    launcher_version: input.launcherVersion,
    resolution_width: width ?? '',
    resolution_height: height ?? '',
    quickPlaySingleplayer: quickPlay.world ?? '',
    quickPlayMultiplayer: quickPlay.server ?? '',
  };
  values.classpath = prepared.classpath.join(values.classpath_separator);
  const fill = (text: string) => text.replace(/\$\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole);
  const flatten = (list: Argument[] | undefined) =>
    (list ?? []).flatMap((a) =>
      typeof a === 'string' ? [a] : allowed(a.rules, target, features) ? ([] as string[]).concat(a.value) : [],
    );

  // Java's options go before the main class and the game's go after it. What a person typed replaces the same option there.
  const ownJvm = groupOptions(splitArguments(input.jvmArgs).map(fill));
  const ownGame = groupOptions(splitArguments(input.gameArgs).map(fill));
  // Mojang's suggested tuning only applies when the person has none of their own.
  const tuning = ownJvm.length ? ownJvm.flat() : flatten(version.arguments?.['default-user-jvm']).map(fill);
  const taken = new Set(ownJvm.map(optionKey));
  // Java doesn't start with a minimum above the maximum, so leave the minimum to Java as well.
  if (taken.has('-Xmx')) taken.add('-Xms');
  /** Java's options stay in the order they were typed, because some only work after another one. */
  const untaken = (args: string[]) => groupOptions(args.map(fill)).filter((o) => !taken.has(optionKey(o))).flat();

  const jvm = version.arguments?.jvm?.length
    ? flatten(version.arguments.jvm)
    : ['-Djava.library.path=${natives_directory}', '-cp', '${classpath}'];
  if (target.os === 'osx') jvm.unshift('-Xdock:name=Minecraft');
  if (prepared.colorFix) jvm.unshift(...legacyFixOptions(prepared.colorFix));
  if (version.logging?.client) {
    jvm.push(version.logging.client.argument.replace('${path}', () => logConfig(version.logging!.client!.file.id)));
  }

  const game = version.minecraftArguments ? version.minecraftArguments.split(' ') : flatten(version.arguments?.game);
  if (version.minecraftArguments) {
    if (player.demo) game.push('--demo');
    if (width) game.push('--width', width, '--height', height!);
  }
  if (input.window === 'fullscreen') game.push('--fullscreen');
  if (quickPlay.server && !quick) {
    const [address = '', port = '25565'] = quickPlay.server.split(':');
    game.push('--server', address, '--port', port);
  }

  // The game doesn't start when it gets the same option twice.
  const options = groupOptions(game.map(fill));
  const keys = new Set(options.map(optionKey));
  const replaced = options.map((o) => ownGame.findLast((mine) => optionKey(mine) === optionKey(o)) ?? o);
  const added = ownGame.filter((mine) => !keys.has(optionKey(mine)));

  return [
    ...untaken([`-Xms${Math.min(input.ram, 1)}G`]),
    ...tuning,
    ...untaken([`-Xmx${input.ram}G`, ...jvm]),
    version.mainClass,
    ...[...replaced, ...added].flat(),
  ];
}
