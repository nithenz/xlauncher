import { delimiter, join } from 'node:path';
import type { Server } from '@shared/types';
import { readJson, writeJson } from './files';
import { ensureFiles, type RemoteFile } from './http';
import { planRuntime, planStandIn, targetFor, type RuntimePlan } from './java';
import { forgeServerReady, installFabricServer, installForgeServer, pickLoaderVersion, type ForgeServer } from './loaders';
import { planLibraries, resolveVersion, versionJson, type VersionJson } from './meta';
import { paths } from './paths';
import { compareVersions, host, type Target } from './platform';
import { forgeFile } from './servers';

export interface PreparedServer {
  java: string;
  javaMajor: number;
  args: string[];
  loaderVersion?: string;
}

const LOG_CONFIGS = 'https://piston-data.mojang.com/v1/objects';
/** Mojang's fixes for the Log4j hole, which let anyone who could chat run code on the server. */
const LOG4J_17 = { name: 'log4j2_17-111.xml', sha1: '4bb89a97a66f350bc9f73b3ca8509632682aea2e' };
const LOG4J_112 = { name: 'log4j2_112-116.xml', sha1: '02937d122c86ce73319ef9975b58896fc1b491d1' };

/** What closes the Log4j hole in a version: a file to log by, or an option. Versions before 1.7 and from 1.18.1 on don't have it. */
export function log4jFix(mc: string): { args: string[]; file?: RemoteFile } {
  const from = (version: string) => compareVersions(mc, version) >= 0;
  if (!from('1.7') || from('1.18.1')) return { args: [] };
  if (from('1.17')) return { args: ['-Dlog4j2.formatMsgNoLookups=true'] };
  const { name, sha1 } = from('1.12') ? LOG4J_112 : LOG4J_17;
  const path = join(paths.assets, 'log_configs', `server-${name}`);
  return { args: [`-Dlog4j.configurationFile=${path}`], file: { urls: [`${LOG_CONFIGS}/${sha1}/${name}`], path, sha1 } };
}

/** The libraries of an old Forge build that its server needs. The list also has the ones for players. */
export const legacyServerLibraries = (version: VersionJson): VersionJson => ({
  ...version,
  libraries: version.libraries
    .filter((l) => l.serverreq || l.name.startsWith('net.minecraftforge:'))
    .map((l) => ({ ...l, clientreq: undefined })),
});

/**
 * An old game needs an Intel Java on an ARM computer, because its graphics libraries exist only for Intel.
 * A server has no graphics, so it runs on an ARM one when there is any.
 */
async function serverRuntime(version: VersionJson, signal: AbortSignal): Promise<{ target: Target; runtime: RuntimePlan }> {
  const usual = await targetFor(version);
  if (usual.arch !== host.arch) {
    const own = await planRuntime(version, host, 'auto', signal).catch(() => undefined);
    signal.throwIfAborted();
    if (own) return { target: host, runtime: own };
  }
  return { target: usual, runtime: await planRuntime(version, usual, 'auto', signal) };
}

/** Downloads and checks everything a server needs, and works out the command that starts it. */
export async function prepareServer(
  server: Server,
  dir: string,
  options: { signal: AbortSignal; verify: boolean; onProgress: (title: string, pct: number) => void },
): Promise<PreparedServer> {
  const { signal, verify, onProgress } = options;
  const { mc, loader } = server;
  /** Downloads files and moves the progress along a part of the bar. */
  const get = async (title: string, files: RemoteFile[], from: number, to: number) => {
    const total = files.reduce((n, f) => n + (f.size ?? 0), 0);
    onProgress(title, from);
    let last = 0;
    await ensureFiles(files, {
      signal,
      verify,
      onProgress: (count, bytes) => {
        if (Date.now() - last < 80) return;
        last = Date.now();
        const part = total ? bytes / total : count / (files.length || 1);
        onProgress(title, Math.floor(from + (to - from) * Math.min(1, Math.max(0, part))));
      },
    });
  };

  onProgress('Reading version details', 0);
  const base = await resolveVersion(mc);
  const download = base.downloads?.server;
  if (!download) throw new Error(`Mojang offers no server for Minecraft ${mc}.`);
  const loaderVersion = loader === 'vanilla' ? undefined : (server.loaderVersion ?? (await pickLoaderVersion(loader, mc)));
  signal.throwIfAborted();

  const planned = await serverRuntime(base, signal);
  const { target } = planned;
  let { runtime } = planned;
  try {
    await get(`Getting Java ${runtime.major}`, runtime.files, 5, 35);
  } catch (error) {
    signal.throwIfAborted();
    const standIn = await planStandIn(base, target);
    if (!standIn) throw error;
    runtime = standIn;
  }
  const java = await runtime.finish();

  const jar = paths.serverJar(mc);
  const jarFile: RemoteFile = { urls: [download.url], path: jar, sha1: download.sha1, size: download.size };
  const fix = log4jFix(mc);
  if (fix.file) await get('Getting the Log4j fix', [fix.file], 35, 36);

  const start = await (async (): Promise<string[]> => {
    if (loader === 'vanilla') {
      await get('Getting the server', [jarFile], 36, 99);
      return ['-jar', jar];
    }
    if (loader === 'fabric') {
      await get('Getting the server', [jarFile], 36, 80);
      const fabric = await installFabricServer(mc, loaderVersion!, signal);
      const { files, classpath } = planLibraries(fabric, target);
      await get('Getting Fabric', files, 80, 99);
      return [`-Dfabric.gameJarPath=${jar}`, '-cp', classpath.join(delimiter), fabric.mainClass];
    }
    if (loader !== 'forge') throw new Error("XLauncher can't run servers with this loader yet.");
    return forge(server, dir, loaderVersion!, { java, target, jarFile, signal, get });
  })();
  signal.throwIfAborted();
  onProgress(`Starting Java ${runtime.major}`, 99);
  return {
    java,
    javaMajor: runtime.major,
    loaderVersion,
    args: [
      `-Xms${Math.min(server.ram, 1)}G`, `-Xmx${server.ram}G`, ...fix.args,
      // From 1.18 on, Mojang's jar unpacks its libraries. This way every server shares them.
      `-DbundlerRepoDir=${paths.root}`,
      ...start, 'nogui',
    ],
  };
}

async function forge(server: Server, dir: string, version: string, how: {
  java: string;
  target: Target;
  jarFile: RemoteFile;
  signal: AbortSignal;
  get: (title: string, files: RemoteFile[], from: number, to: number) => Promise<void>;
}): Promise<string[]> {
  const { java, target, jarFile, signal, get } = how;
  const file = forgeFile(server.id);
  let known = await readJson<ForgeServer>(file);
  if (!(await forgeServerReady(known, version, dir))) {
    await get('Installing Forge. This takes a minute the first time', [], 40, 40);
    known = await installForgeServer(version, java, dir, signal);
    await writeJson(file, known);
  }
  if (!known?.legacy) return known!.args!;
  const { files, classpath } = planLibraries(legacyServerLibraries(await versionJson(known.legacy.id)), target);
  await get('Getting the server', [jarFile, ...files], 45, 99);
  return ['-cp', [...classpath, jarFile.path].join(delimiter), known.legacy.main];
}
