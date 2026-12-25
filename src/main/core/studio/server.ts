import { spawn } from 'node:child_process';
import { copyFile, link, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, delimiter, dirname, join } from 'node:path';
import type { LogLine, StudioWorldCase, StudioWorldOutcome } from '@shared/types';
import { ensureFiles } from '../http';
import { javaEnv, targetFor } from '../java';
import { installFabric } from '../loaders';
import { LogReader } from '../logs';
import { planLibraries, versionJson } from '../meta';
import { paths } from '../paths';

/**
 * Tests a mod in a world, on a Minecraft server that has no window and takes nobody's screen.
 *
 * The server is Mojang's own, started through Fabric Loader with Fabric API's switch for game
 * tests on. With that switch the server makes an empty world of its own, runs every test the mods
 * registered, writes down how each went, and stops. It runs in a folder inside the project, apart
 * from the instance, so the player's worlds and settings are never touched.
 *
 * The switch and the report are Fabric API's, described with its fabric-gametest-api-v1 module:
 * -Dfabric-api.gametest, and -Dfabric-api.gametest.report-file for the report.
 */

/** What Fabric Loader starts a server with. */
const SERVER_MAIN = 'net.fabricmc.loader.impl.launch.knot.KnotServer';
/** The class of Fabric API that marks a test. Where it is missing, there is nothing to run tests with. */
export const GAME_TEST = 'net/fabricmc/fabric/api/gametest/v1/GameTest.class';
/** How the test that Studio adds is called, which lists what the mod registered. It isn't one of the mod's own tests. */
export const SWEEP = 'studio_sweep_of_what_is_registered';
const SAID = '[studio] registered ';

export interface Server {
  /** Mojang's server for this version of the game. */
  jar: string;
  /** What the loader itself is made of. It finds the game and the mods by itself. */
  classpath: string[];
  mainClass: string;
}

/** Gets what a Fabric server of a version is made of: Mojang's server jar, and the loader with its libraries. */
export async function prepareServer(mc: string, loaderVersion: string, signal?: AbortSignal): Promise<Server> {
  const base = await versionJson(mc);
  const server = base.downloads?.server;
  if (!server) throw new Error(`Mojang offers no server for Minecraft ${mc}, so a mod can't be tested in a world on it.`);
  const jar = join(dirname(paths.versionJar(mc)), `${mc}-server.jar`);
  // The loader's own version file lists only what the loader adds to the game, which is all a server needs to be started with.
  const loader = planLibraries(await versionJson(await installFabric(mc, loaderVersion, signal)), await targetFor(base));
  await ensureFiles([{ urls: [server.url], path: jar, sha1: server.sha1, size: server.size }, ...loader.files], { signal });
  return { jar, classpath: loader.classpath, mainClass: SERVER_MAIN };
}

/** The code of the test that Studio adds to a mod's own: it says what the mod registered, for the launcher to hold against the mod's files. */
export const sweepSource = (modId: string) => ({
  path: `studio_sweep/${modId}/Registered.java`,
  name: `studio_sweep.${modId}.Registered`,
  text: `package studio_sweep.${modId};

import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.gametest.framework.GameTestHelper;

public class Registered {
    @GameTest
    public void ${SWEEP}(GameTestHelper helper) {
        for (Object id : BuiltInRegistries.ITEM.keySet()) say("item", id);
        for (Object id : BuiltInRegistries.BLOCK.keySet()) say("block", id);
        System.out.println("${SAID}done");
        helper.succeed();
    }

    private static void say(String kind, Object id) {
        if (String.valueOf(id).startsWith("${modId}:")) System.out.println("${SAID}" + kind + " " + id);
    }
}
`,
});

const unescape = (text: string) => text.replace(/&(lt|gt|quot|apos|amp|#(\d+)|#x([0-9a-f]+));/gi, (_, name: string, dec?: string, hex?: string) =>
  dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[name.toLowerCase()]!);
const attribute = (tag: string, name: string) => {
  const [, value] = new RegExp(`\\s${name}="([^"]*)"`).exec(tag) ?? [];
  return value === undefined ? undefined : unescape(value);
};

/** Reads the report the server writes, which is in the form JUnit made usual: a testcase for each test, with a failure inside when it failed. */
export function readReport(xml: string): StudioWorldCase[] {
  const cases: StudioWorldCase[] = [];
  for (const [, alone, opened, inside = ''] of xml.matchAll(/<testcase\b((?:"[^"]*"|[^>"\/])*)\/>|<testcase\b((?:"[^"]*"|[^>"])*)>([\s\S]*?)<\/testcase>/g)) {
    const tag = alone ?? opened!;
    const name = attribute(tag, 'name');
    if (!name) continue;
    const [, failed] = /<(?:failure|error)\b((?:"[^"]*"|[^>"])*)>/.exec(inside) ?? [];
    // A mark may be inside what is quoted, so a tag ends at the first one outside of it. A test that needn't pass is written down as skipped when it fails.
    const [, skipped] = /<skipped\b((?:"[^"]*"|[^>"])*)>/.exec(inside) ?? [];
    const seconds = Number(attribute(tag, 'time'));
    const told = failed ?? skipped;
    cases.push({
      name,
      ok: told === undefined,
      required: skipped === undefined,
      ...(Number.isFinite(seconds) ? { seconds } : {}),
      ...(told !== undefined && attribute(told, 'message') ? { message: attribute(told, 'message') } : {}),
    });
  }
  return cases;
}

export interface WorldRunInput {
  /** The folder the server runs in. It is emptied first. */
  dir: string;
  java: string;
  server: Server;
  /** Every mod the server gets: the mod itself, its tests, and the instance's other mods. */
  mods: string[];
  /** How long the server may take, in seconds. */
  timeout: number;
  signal?: AbortSignal;
  /** Told about every line the server writes. */
  onLine?(line: LogLine): void;
}

export interface WorldRun {
  outcome: StudioWorldOutcome;
  /** The mod's own tests, without the one Studio adds. */
  tests: StudioWorldCase[];
  /** What the mod registered, as the test that Studio adds said it. Missing when that test didn't run. */
  registered?: { items: string[]; blocks: string[] };
  lines: LogLine[];
}

const LINES_KEPT = 5000;

/** Starts the server with the tests switched on, waits until it has stopped, and reads what it wrote down. */
export async function runWorldTests({ dir, java, server, mods, timeout, signal, onLine }: WorldRunInput): Promise<WorldRun> {
  signal?.throwIfAborted();
  await rm(dir, { recursive: true, force: true });
  await mkdir(join(dir, 'mods'), { recursive: true });
  for (const mod of mods) {
    const to = join(dir, 'mods', basename(mod));
    // A link takes no room. Across disks there is no such thing, and then it is a copy.
    await link(mod, to).catch(() => copyFile(mod, to));
  }
  // Only ever reached when the player has agreed in the settings. See the service.
  await writeFile(join(dir, 'eula.txt'), 'eula=true\n');
  const report = join(dir, 'studio-report.xml');

  const lines: LogLine[] = [];
  const items = new Set<string>();
  const blocks = new Set<string>();
  let swept = false;
  const reader = new LogReader((line) => {
    const at = line.text.indexOf(SAID);
    if (at >= 0) {
      const [kind, id] = line.text.slice(at + SAID.length).trim().split(' ');
      if (kind === 'done') swept = true;
      else if (id) (kind === 'item' ? items : blocks).add(id);
      return;
    }
    if (lines.length < LINES_KEPT) lines.push(line);
    onLine?.(line);
  });

  const args = [
    `-Dfabric.gameJarPath=${server.jar}`, '-Dfabric-api.gametest', `-Dfabric-api.gametest.report-file=${report}`,
    '-cp', server.classpath.join(delimiter), server.mainClass, 'nogui',
  ];
  let late = false;
  const code = await new Promise<number | null>((done, fail) => {
    const child = spawn(java.replace(/javaw\.exe$/i, 'java.exe'), args, { cwd: dir, env: javaEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const stop = () => void child.kill();
    const timer = setTimeout(() => ((late = true), stop()), timeout * 1000);
    signal?.addEventListener('abort', stop, { once: true });
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (chunk: string) => reader.write(chunk));
    const over = () => (clearTimeout(timer), signal?.removeEventListener('abort', stop));
    child.once('error', (error) => (over(), fail(new Error(`Couldn't start the server: ${error.message}`))));
    child.once('close', (exit) => (over(), done(exit)));
  });
  reader.end();
  signal?.throwIfAborted();

  const all = readReport(await readFile(report, 'utf8').catch(() => ''));
  const tests = all.filter((test) => !test.name.toLowerCase().includes(SWEEP));
  const registered = swept ? { items: [...items].sort(), blocks: [...blocks].sort() } : undefined;
  const outcome: StudioWorldOutcome = late ? 'timeout'
    : all.length ? (tests.some((test) => !test.ok && test.required) ? 'failed' : tests.length ? 'passed' : code === 0 ? 'none' : 'crashed')
    : code === 0 ? 'none' : 'crashed';
  return { outcome, tests, registered, lines };
}
