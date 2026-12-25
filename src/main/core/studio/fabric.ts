import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, delimiter, dirname, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { studioCannot } from '@shared/studio';
import type { StudioProblem, StudioProject } from '@shared/types';
import { exists } from '../files';
import { ensureFiles } from '../http';
import { javaEnv } from '../java';
import { paths } from '../paths';
import { openZip, writeZip } from '../zip';
import { openReference } from './reference';
import { tweakerOf, widen } from './widen';

/**
 * How Studio builds a Fabric mod for Minecraft 26.1 and newer.
 *
 * Since 26.1 the game isn't obfuscated any more, so a mod compiles against the game's own jar as
 * it is, with nothing to translate back afterwards. That is why this needs no Gradle and no Loom:
 * the compiler gets exactly the files the instance runs, and the result goes into its mods.
 * Older versions do need those tools, and will be built another way.
 */

/** This is the only way of building so far, so what it can build for is all that Studio can. */
export const cannotBuild = studioCannot;

const className = (modId: string) => modId.split('_').filter(Boolean).map((part) => part[0]!.toUpperCase() + part.slice(1)).join('');
/** Where the mod's own code goes. */
export const packageOf = (project: Pick<StudioProject, 'modId'>) => `studio.${project.modId}`;

/** The files of a mod that does nothing yet, laid out the way Fabric's own template is. */
export function scaffold(project: StudioProject): { path: string; text: string }[] {
  const { modId, name } = project;
  const main = className(modId);
  const pack = packageOf(project);
  return [
    {
      path: 'src/main/resources/fabric.mod.json',
      text: `${JSON.stringify({
        schemaVersion: 1,
        id: modId,
        version: '0.1.0',
        name,
        description: '',
        environment: '*',
        entrypoints: { main: [`${pack}.${main}`] },
        depends: { fabricloader: '*' },
      }, null, 2)}\n`,
    },
    {
      path: `src/main/java/${pack.replaceAll('.', '/')}/${main}.java`,
      text: `package ${pack};

import net.fabricmc.api.ModInitializer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

public class ${main} implements ModInitializer {
    public static final String MOD_ID = "${modId}";
    public static final Logger LOGGER = LoggerFactory.getLogger(MOD_ID);

    @Override
    public void onInitialize() {
        LOGGER.info("${modId} is ready");
    }
}
`,
    },
    { path: `src/main/resources/assets/${modId}/lang/en_us.json`, text: '{}\n' },
  ];
}

/**
 * What the AI in Studio is told about making a mod this way. Only what follows from how the mod is
 * built here and can't be looked up in the game: the rest it finds with its tools.
 */
export const GUIDE = `# This project: a Fabric mod for Minecraft 26.1 or newer

Since 26.1 the game isn't obfuscated. Its classes go by Mojang's own names, not by Yarn's, and some were renamed along the way, so look a class up before you use it.

Where things go:
- src/main/java holds the code that runs everywhere, in the game and on a server.
- src/client/java holds the code that only the game's window runs: rendering, screens, key bindings. Code under src/main/java can't use it.
- src/test/java holds tests in a world, which test_in_world runs on a server. They are built into a mod of their own that the player's game never gets, so the mod's own code can't use them. src/test/resources is there for what only the tests need.
- src/main/resources holds fabric.mod.json, assets/<mod id>/ for textures, models and translations, and data/<mod id>/ for recipes, loot tables and tags. src/client/resources is there for what only the window needs.
- Text the player sees goes into assets/<mod id>/lang/en_us.json.

fabric.mod.json: "id" has to stay as it is. What the game starts is listed under "entrypoints", as "main" and "client". What the mod needs is listed under "depends", such as "fabric-api": "*" when it uses Fabric API.

XLauncher builds the mod itself, without Gradle. All the code is compiled against exactly what the instance runs, which is the game, Fabric Loader and the mods in its mods folder, and packed with the resources into one jar. So:
- There is no build.gradle, and a library that isn't in the instance can't be added. Fabric API is there only when it is among the instance's mods, which are listed with the request. Without it, do without, or say that the player has to add Fabric API to the instance first.
- Annotation processors don't run. Mixins work all the same, because no names are changed: list the mixin's config under "mixins" in fabric.mod.json and leave "refmap" out of it. Nothing checks a mixin while building, so check what it targets with read_game. A mistake in one shows only in a try.
- A class tweaker, which older guides call an access widener, works: it opens private or final classes, methods and fields of the game. Put it in src/main/resources as <mod id>.classtweaker, name it in fabric.mod.json as "accessWidener": "<mod id>.classtweaker", and start it with the line: classTweaker v1 official. After that, one line for each thing: accessible class <class>, accessible method <class> <name> <descriptor>, accessible field <class> <name> <descriptor>, extendable class <class>, extendable method <class> <name> <descriptor>, or mutable field <class> <name> <descriptor>. Classes are written with slashes, and a descriptor is the type as a class file writes it, such as (Lnet/minecraft/world/item/ItemStack;)V or I. A build says when a line names something that isn't there.

The player can also add plain items and blocks without you, in Studio's Visual view. Those are registered in VisualContent.java in the mod's package, one line each between two comments that start with "Visual view:". Leave those two comments where they are. To give such an item behavior of its own, take its line out from between them and register it in your own code instead.

Recent versions ask for more than older guides say. Before you add an item or a block, read how the game's own Items and Blocks classes register theirs in this version, and look in assets/minecraft/ at every file one of the game's own items has. Item and block textures are 16 by 16 unless there is a reason for another size.`;

/** Code and other files each have a place for what every side runs and one for what only the game's window does. */
/** Where the classes go that the mod's class tweaker opened, inside the folder a build works in. Only the compiler reads them. */
const WIDENED = 'widened';

export const SOURCES = ['src/main/java', 'src/client/java'];
export const RESOURCES = ['src/main/resources', 'src/client/resources'];

/**
 * The compiler: Eclipse's, which is one small jar that runs on Java itself. Java's own compiler
 * only comes with a full development kit, which the Java that Mojang ships for the game isn't.
 */
const COMPILER = { version: '3.47.0', sha1: '662cd68251ff9363512553661e680915d053b285', newest: 27 };
/** Maven Central, and Google's copy of it for when that one doesn't answer. The file is checked either way. */
const COMPILER_FROM = ['https://repo1.maven.org/maven2', 'https://maven-central.storage-download.googleapis.com/maven2'];

export async function ensureCompiler(signal?: AbortSignal): Promise<string> {
  const { version, sha1 } = COMPILER;
  const path = join(paths.cache, 'studio', `ecj-${version}.jar`);
  let failure: unknown;
  for (const from of COMPILER_FROM) {
    try {
      await ensureFiles([{ urls: [`${from}/org/eclipse/jdt/ecj/${version}/ecj-${version}.jar`], path, sha1 }], { signal, verify: true });
      return path;
    } catch (error) {
      signal?.throwIfAborted();
      failure = error;
    }
  }
  throw new Error("Couldn't download the compiler. Check your connection and try again.", { cause: failure });
}

const exec = promisify(execFile);
const program = (java: string) => java.replace(/javaw\.exe$/i, 'java.exe');
const homeOf = (java: string) => dirname(dirname(java));
const asked = new Map<string, Promise<boolean>>();

/** Whether a Java has the part that the compiler is built on. One that was trimmed down to run a game may not. */
export function canCompile(java: string): Promise<boolean> {
  let answer = asked.get(java);
  if (!answer) {
    answer = exec(program(java), ['--list-modules'], { timeout: 20_000, env: javaEnv(), windowsHide: true })
      .then(({ stdout }) => /^java\.compiler(@|\s|$)/m.test(stdout), () => false);
    asked.set(java, answer);
  }
  return answer;
}

export interface OtherJava {
  path: string;
  major: number;
}

/**
 * Picks the Java that runs the compiler. The game's own is the first choice. When it can't, another
 * Java of this computer does the work, and still compiles against the game's Java.
 */
export async function compilerJava(java: string, others: OtherJava[]): Promise<{ java: string; system?: string }> {
  if (await canCompile(java)) return { java: program(java) };
  const home = homeOf(java);
  if (await exists(join(home, 'lib', 'jrt-fs.jar'))) {
    for (const other of others.filter((o) => o.major >= 17).sort((a, b) => b.major - a.major)) {
      if (await canCompile(other.path)) return { java: program(other.path), system: home };
    }
  }
  throw new Error("The Java this Minecraft version runs on can't compile, and no other Java on this computer can. Install a JDK, version 17 or newer, and add it under Java in Settings.");
}

/** Every file under a folder, as paths from that folder with forward slashes. Nothing, when the folder isn't there. */
export async function filesIn(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true }).catch(() => []);
  return entries.filter((e) => e.isFile()).map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join('/')).sort();
}

/**
 * A mod can carry other mods inside it, and Fabric API is nothing but such parts. The compiler only
 * looks into the outer jar, so the inner ones are taken out and listed next to it.
 */
export async function withNested(jars: string[], into: string): Promise<string[]> {
  const all: string[] = [];
  for (const jar of jars) {
    all.push(jar);
    const info = await stat(jar).catch(() => undefined);
    if (!info) continue;
    const dir = join(into, createHash('sha1').update(`${basename(jar)}:${info.size}:${info.mtimeMs}`).digest('hex').slice(0, 16));
    const listFile = join(dir, 'inner.json');
    let inner = await readFile(listFile, 'utf8').then((text) => JSON.parse(text) as string[], () => undefined);
    if (!inner) {
      inner = [];
      const zip = await openZip(jar).catch(() => undefined);
      if (!zip) continue;
      try {
        const about = zip.has('fabric.mod.json') ? (JSON.parse((await zip.read('fabric.mod.json')).toString('utf8')) as { jars?: { file?: string }[] }) : {};
        for (const { file } of about.jars ?? []) {
          if (typeof file !== 'string' || !zip.has(file)) continue;
          await zip.extract(file, join(dir, basename(file)));
          inner.push(basename(file));
        }
      } catch {
        // Not a mod that this can read. The jar itself is still on the list.
      } finally {
        zip.close();
      }
      await mkdir(dir, { recursive: true });
      await writeFile(listFile, JSON.stringify(inner));
    }
    all.push(...(await withNested(inner.map((name) => join(dir, name)), into)));
  }
  return all;
}

/** Everything the compiler is given to build against: what the game is made of, the instance's other mods, and the mods inside those. */
export const libraries = async (classpath: string[], mods: string[]) => [...classpath, ...(await withNested(mods, join(paths.cache, 'studio', 'inner')))];

/** Reads what the compiler wrote: "path:line: error: text", then the line of code and where in it. */
export function readProblems(output: string, dir: string): StudioProblem[] {
  const problems: StudioProblem[] = [];
  for (const line of output.split(/\r?\n/)) {
    const [, file, at, kind, text] = /^(.+?):(\d+): (error|warning|info): (.*)$/.exec(line) ?? [];
    if (!file || !text) continue;
    const inside = relative(dir, file);
    problems.push({
      file: inside.startsWith('..') ? file : inside.split(sep).join('/'),
      line: Number(at),
      error: kind === 'error',
      text,
    });
  }
  return problems;
}

/** In the compiler's options file a path is in quotes, and Windows paths are written with forward slashes, which Java takes too. */
function quoted(path: string): string {
  if (path.includes('"')) throw new Error(`Studio can't work with a quotation mark in a path: ${path}`);
  return `"${process.platform === 'win32' ? path.replaceAll('\\', '/') : path}"`;
}

function run(java: string, args: string[], cwd: string, signal?: AbortSignal): Promise<{ code: number | null; output: string }> {
  return new Promise((done, fail) => {
    const child = spawn(java, args, { cwd, env: javaEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal, timeout: 10 * 60_000 });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (chunk: string) => (output += chunk));
    child.once('error', (error) => fail(signal?.aborted ? (signal.reason as Error) : new Error(`Couldn't start the compiler: ${error.message}`)));
    child.once('close', (code) => done({ code, output }));
  });
}

/** Shows at most this many problems. The first ones usually cause the rest. */
const PROBLEM_LIMIT = 50;

interface CompileInput {
  /** The project's folder, which the folders with code are in and problems are named from. */
  dir: string;
  /** The folders with the code, from the project's folder. Ones without any code are left out. */
  folders: string[];
  /** Where the classes go. */
  classes: string;
  /** Where the compiler's options are written down for it. */
  options: string;
  java: string;
  javaMajor: number;
  /** Every jar the code is compiled against. */
  against: string[];
  others: OtherJava[];
  signal?: AbortSignal;
}

/** Compiles the Java code in some folders of a project. Resolves to what the compiler found. */
async function compile({ dir, folders, classes, options: optionsFile, java, javaMajor, against, others, signal }: CompileInput): Promise<StudioProblem[]> {
  const sources: string[] = [];
  for (const source of folders) if ((await filesIn(join(dir, source))).some((file) => file.endsWith('.java'))) sources.push(join(dir, source));
  if (!sources.length) return [];
  const [compiler, jar] = await Promise.all([compilerJava(java, others), ensureCompiler(signal)]);
  const options = [
    // The compiler may be older than a Java that comes out after it. It then writes for the newest one it knows.
    `-${Math.min(javaMajor, COMPILER.newest)}`, '-proc:none', '-nowarn', '-Xemacs', '-encoding', 'UTF-8',
    ...(compiler.system ? ['--system', quoted(compiler.system)] : []),
    '-d', quoted(classes),
    ...(against.length ? ['-cp', quoted(against.join(delimiter))] : []),
    ...sources.map(quoted),
  ];
  // In a file, because the list of libraries alone can be longer than a command may be on Windows.
  await writeFile(optionsFile, options.join('\n'));
  const { code, output } = await run(compiler.java, ['-jar', jar, `@${optionsFile}`], dir, signal);
  signal?.throwIfAborted();
  const problems = readProblems(output, dir);
  if (code !== 0 && !problems.some((p) => p.error)) {
    problems.push({ file: '', line: 0, error: true, text: output.trim().split(/\r?\n/).slice(-6).join('\n') || `The compiler stopped with ${code ?? 'a signal'}.` });
  }
  return problems;
}

export interface BuildInput {
  project: StudioProject;
  /** The project's folder. */
  dir: string;
  /** The Java the game runs on, and its version. */
  java: string;
  javaMajor: number;
  /** What the game itself is made of: its libraries, the loader and the game's own jar. */
  classpath: string[];
  /** The other mods of the instance. */
  mods: string[];
  /** Other Javas on this computer, for when the game's own can't compile. */
  others: OtherJava[];
  signal?: AbortSignal;
}

export interface BuildOutput {
  problems: StudioProblem[];
  /** The built mod. Missing when something kept it from being built. */
  jar?: string;
}


/** Compiles the project's code against the instance and packs it, with its other files, into one jar. */
export async function build({ project, dir, java, javaMajor, classpath, mods, others, signal }: BuildInput): Promise<BuildOutput> {
  const out = join(dir, 'build');
  const classes = join(out, 'classes');
  await rm(classes, { recursive: true, force: true });
  await mkdir(classes, { recursive: true });
  const problems: StudioProblem[] = [];

  const against = await libraries(classpath, mods);
  // What the mod's class tweaker opens in the game is opened for the compiler too, in copies it looks at first.
  const opened = join(out, WIDENED);
  const resources = new Map<string, string>();
  for (const from of RESOURCES) for (const name of await filesIn(join(dir, from))) resources.set(name, `${from}/${name}`);
  const tweaker = await tweakerOf(new Map([...resources].map(([name, at]) => [name, join(dir, at)])));
  if (tweaker) problems.push(...(await widen({ text: tweaker.text, file: resources.get(tweaker.name)!, reference: openReference(against), into: opened })));
  else await rm(opened, { recursive: true, force: true });
  problems.push(...(await compile({ dir, folders: SOURCES, classes, options: join(out, 'compiler-options.txt'), java, javaMajor, against: [...(tweaker ? [opened] : []), ...against], others, signal })));

  const files = new Map<string, string>();
  for (const from of [classes, ...RESOURCES.map((r) => join(dir, r))]) for (const name of await filesIn(from)) files.set(name, join(from, name));
  const aboutFile = files.get('fabric.mod.json');
  if (!aboutFile) {
    problems.push({ file: 'src/main/resources/fabric.mod.json', line: 0, error: true, text: "This file is missing. Without it the game doesn't know that this is a mod." });
  } else {
    try {
      const about = JSON.parse(await readFile(aboutFile, 'utf8')) as { id?: unknown };
      if (about.id !== project.modId) {
        problems.push({ file: 'src/main/resources/fabric.mod.json', line: 0, error: true, text: `"id" has to stay "${project.modId}", which is what Studio knows this mod by.` });
      }
    } catch (error) {
      problems.push({ file: 'src/main/resources/fabric.mod.json', line: 0, error: true, text: `This isn't valid JSON: ${error instanceof Error ? error.message : String(error)}` });
    }
  }

  const shown = problems.slice(0, PROBLEM_LIMIT);
  if (problems.some((p) => p.error)) return { problems: shown };
  const jar = join(out, `${project.modId}.jar`);
  await writeZip(jar, [
    { name: 'META-INF/MANIFEST.MF', data: () => Buffer.from('Manifest-Version: 1.0\r\nCreated-By: XLauncher Studio\r\n\r\n') },
    ...[...files].map(([name, path]) => ({ name, data: () => readFile(path) })),
  ]);
  return { problems: shown, jar };
}

/** Where a mod's tests in a world are: code that sets up a small scene and says what has to come true in it. */
export const TEST_SOURCES = ['src/test/java'];
const TEST_RESOURCES = ['src/test/resources'];

export interface TestBuildInput extends BuildInput {
  /** The built mod, which the tests are compiled against. */
  modJar: string;
  /** Code that Studio adds to the mod's own tests. When it doesn't compile it is left out, and the mod's tests run without it. */
  extra?: { path: string; name: string; text: string };
}

export interface TestBuildOutput {
  problems: StudioProblem[];
  /** The tests as a mod of their own, which only the test server gets. Missing when they didn't build. */
  jar?: string;
  /** The classes with tests in them, by their full names. */
  classes: string[];
  /** Whether the code Studio adds is in it. */
  extra: boolean;
}

/**
 * Builds a mod's tests into a mod of their own, next to the mod and not inside it, so that what a
 * player gets has no tests in it. Its fabric.mod.json is written here: every class under
 * src/test/java that marks a method with @GameTest is listed as an entry point for Fabric API's
 * game tests, which is how the server finds them.
 */
export async function buildTests({ project, dir, java, javaMajor, classpath, mods, others, modJar, extra, signal }: TestBuildInput): Promise<TestBuildOutput> {
  const out = join(dir, 'build');
  const classes = join(out, 'test-classes');
  await rm(classes, { recursive: true, force: true });
  await mkdir(classes, { recursive: true });
  const opened = join(out, WIDENED);
  const against = [...((await exists(opened)) ? [opened] : []), ...(await libraries(classpath, mods)), modJar];
  const shared = { dir, java, javaMajor, others, signal };

  const problems = await compile({ ...shared, folders: TEST_SOURCES, classes, options: join(out, 'test-compiler-options.txt'), against });
  const entries: string[] = [];
  for (const from of TEST_SOURCES) {
    for (const name of (await filesIn(join(dir, from))).filter((file) => file.endsWith('.java'))) {
      if (/@GameTest\b/.test(await readFile(join(dir, from, name), 'utf8'))) entries.push(name.slice(0, -5).replaceAll('/', '.'));
    }
  }
  if (problems.some((p) => p.error)) return { problems: problems.slice(0, PROBLEM_LIMIT), classes: entries, extra: false };

  let added = false;
  if (extra) {
    // On its own, and against the tests' classes only in that it shares their folder: a mistake in it is Studio's, not the mod's.
    const own = join(out, 'sweep');
    await rm(own, { recursive: true, force: true });
    await mkdir(dirname(join(own, 'java', extra.path)), { recursive: true });
    await writeFile(join(own, 'java', extra.path), extra.text);
    const found = await compile({ ...shared, folders: ['build/sweep/java'], classes, options: join(out, 'sweep-compiler-options.txt'), against }).catch(() => undefined);
    added = !!found && !found.some((p) => p.error);
  }

  const files = new Map<string, string>();
  for (const from of [classes, ...TEST_RESOURCES.map((r) => join(dir, r))]) for (const name of await filesIn(from)) files.set(name, join(from, name));
  files.delete('fabric.mod.json');
  const about = {
    schemaVersion: 1,
    id: `${project.modId}_tests`,
    version: '0.0.0',
    name: `${project.name}: tests`,
    environment: '*',
    entrypoints: { 'fabric-gametest': [...entries, ...(added ? [extra!.name] : [])] },
    depends: { [project.modId]: '*' },
  };
  const jar = join(out, `${project.modId}-tests.jar`);
  await writeZip(jar, [
    { name: 'META-INF/MANIFEST.MF', data: () => Buffer.from('Manifest-Version: 1.0\r\nCreated-By: XLauncher Studio\r\n\r\n') },
    { name: 'fabric.mod.json', data: () => Buffer.from(JSON.stringify(about, null, 2)) },
    ...[...files].map(([name, path]) => ({ name, data: () => readFile(path) })),
  ]);
  return { problems: problems.slice(0, PROBLEM_LIMIT), jar, classes: entries, extra: added };
}
