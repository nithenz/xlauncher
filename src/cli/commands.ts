import { CHOICES, settingFits } from '@shared/settings';
import {
  EVENTS, LOADER_NAMES, LOADERS, SCENES, STUDIO_EFFORTS, WINDOW_SIZE,
  type Api, type ContentItem, type ContentKind, type Instance, type InstancePatch, type Job, type LogLevel, type LogLine,
  type ProjectType, type Scene, type Session, type Settings, type SignInEvent, type StudioBuild, type StudioKey, type StudioOutcome, type StudioWorldCase, type StudioWorldOutcome,
  type StudioProject, type StudioRun, type StudioRunEvent, type StudioStep, type World, type WindowSize,
} from '@shared/types';
import { join } from 'node:path';
import type { Client } from './client';
import { duration, facts, table, when } from './format';

/** Every option of every command. A command only takes the ones it names, and the ones in COMMON. */
export const OPTIONS = {
  json: { type: 'boolean' },
  dev: { type: 'boolean' },
  data: { type: 'string' },
  'no-start': { type: 'boolean' },
  instance: { type: 'string' },
  keep: { type: 'boolean' },
  timeout: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'V' },
  yes: { type: 'boolean', short: 'y' },
  mc: { type: 'string' },
  loader: { type: 'string' },
  'loader-version': { type: 'string' },
  ram: { type: 'string' },
  scene: { type: 'string' },
  name: { type: 'string' },
  java: { type: 'string' },
  window: { type: 'string' },
  'jvm-args': { type: 'string' },
  'game-args': { type: 'string' },
  pin: { type: 'boolean' },
  unpin: { type: 'boolean' },
  worlds: { type: 'boolean' },
  world: { type: 'string' },
  server: { type: 'string' },
  wait: { type: 'boolean' },
  follow: { type: 'boolean', short: 'f' },
  level: { type: 'string' },
  kind: { type: 'string' },
  updates: { type: 'boolean' },
  type: { type: 'string' },
  sort: { type: 'string' },
  page: { type: 'string' },
  for: { type: 'string' },
  model: { type: 'string' },
  effort: { type: 'string' },
  'no-wait': { type: 'boolean' },
} as const;

export type OptionName = keyof typeof OPTIONS;
export type Options = { [K in OptionName]?: (typeof OPTIONS)[K]['type'] extends 'boolean' ? boolean : string };

/** What every command takes. A description that starts with <a word> is of an option that takes a value. */
export const COMMON: Partial<Record<OptionName, string>> = {
  json: 'Print the result as JSON',
  dev: 'Work with a development build, which keeps its own data',
  data: "<folder> Work with the launcher that keeps its data here. XLAUNCHER_DATA does the same",
  'no-start': "Only talk to a launcher that is running already, and end with 3 when none is",
  help: 'Show this',
  version: 'Show the version of xlmc',
};

/** The command was put wrongly, and nothing was done. */
export class UsageError extends Error {}

export interface Io {
  /** A line of the result. */
  out(text: string): void;
  /** A line for whoever is reading along: what is going on, and what went wrong. */
  err(text: string): void;
  env: NodeJS.ProcessEnv;
  /** The folder that relative paths start in. */
  cwd: string;
  /** Starts the launcher on a data folder in the background, without a window. Without this, only a running one is talked to. */
  start?(dir: string): void | Promise<void>;
  /** Runs the launcher on a data folder right here, without a window, until it is stopped. */
  serve?(dir: string): Promise<void>;
  /** Asks for something that isn't to be seen: typed without showing it, or read from what is piped in. */
  secret?(question: string): Promise<string>;
  /** Calls the listener when Ctrl+C is pressed, once, in place of ending right there. Gives back how to call that off. */
  interrupted?(listener: () => void): () => void;
}

export interface Context {
  client: Client;
  api: Api;
  /** What was typed after the command, without the options. */
  args: string[];
  options: Options;
  io: Io;
  /** Turns a path as it was typed into a full one. The launcher would read a relative one from its own folder. */
  path(typed: string): string;
  /** Set to end as a failure after the result has been printed. */
  failed: boolean;
}

export interface Command<T = unknown> {
  /** What it takes by position: <needed>, [optional], and ... after the last when there can be more. */
  args?: string;
  about: string;
  options?: Partial<Record<OptionName, string>>;
  /** Set for the one command that is the launcher, where every other talks to it. */
  serves?: true;
  run(c: Context): Promise<T>;
  /** The result in words. Without it, and always with --json, the result is printed as JSON. */
  show?(result: T, c: Context): string;
}

const command = <T>(spec: Command<T>) => spec as Command;

const KINDS: ContentKind[] = ['mod', 'resourcepack', 'shader'];
const KIND_NAMES: Record<ContentKind, string> = { mod: 'Mod', resourcepack: 'Resource pack', shader: 'Shader' };
const TYPES: ProjectType[] = ['mod', 'modpack', 'resourcepack', 'shader'];
const LEVELS: LogLevel[] = ['DEBUG', 'INFO', 'WARN', 'ERROR'];
const SORTS = ['relevance', 'downloads', 'follows', 'newest', 'updated'] as const;

function oneOf<T extends string>(value: string | undefined, choices: readonly T[], what: string): T | undefined {
  if (value === undefined) return undefined;
  const found = choices.find((choice) => choice.toLowerCase() === value.toLowerCase());
  if (!found) throw new UsageError(`${what} is one of ${choices.join(', ')}.`);
  return found;
}

function number(value: string | undefined, what: string): number | undefined {
  if (value === undefined) return undefined;
  if (!value.trim() || !Number.isFinite(Number(value))) throw new UsageError(`${what} takes a number.`);
  return Number(value);
}

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Finds what a name stands for among things that each have an id and a name. The id comes first. */
function pick<T>(all: T[], typed: string, idOf: (item: T) => string, nameOf: (item: T) => string, what: string, list: string): T {
  const exact = all.find((item) => idOf(item) === typed);
  if (exact) return exact;
  const named = all.filter((item) => same(nameOf(item), typed));
  if (named.length === 1) return named[0]!;
  if (named.length > 1) throw new Error(`${named.length} ${what}s are called ${typed}. Say which by its id: ${named.map(idOf).join(', ')}.`);
  throw new Error(`There is no ${what} called ${typed}. "xlmc ${list}" shows them all.`);
}

const findInstance = async (api: Api, typed: string): Promise<Instance> =>
  pick((await api.snapshot()).instances, typed, (i) => i.id, (i) => i.name, 'instance', 'instance list');

const findProject = async (api: Api, typed: string): Promise<StudioProject> =>
  pick(await api.studioProjects(), typed, (p) => p.id, (p) => p.name, 'Studio project', 'studio list');

const findWorld = async (api: Api, instance: Instance, typed: string): Promise<World> =>
  pick((await api.worlds(instance.id)).worlds, typed, (w) => w.id, (w) => w.name, 'world', `world list ${instance.id}`);

async function findContent(api: Api, instance: Instance, typed: string, kind?: ContentKind): Promise<ContentItem> {
  const items = (await Promise.all((kind ? [kind] : KINDS).map((k) => api.content(instance.id, k)))).flat();
  // The file can be named in full, without its ending, or by what the mod calls itself.
  const found = items.find((i) => i.file === typed) ?? items.find((i) => same(i.file.replace(/\.(jar|zip)$/i, ''), typed));
  return found ?? pick(items, typed, (i) => i.file, (i) => i.name, 'file', `content list ${instance.id}`);
}

type State = 'idle' | 'launching' | 'running';
function stateOf(sessions: Session[], id: string): State {
  const phase = sessions.find((s) => s.instanceId === id)?.phase;
  return phase === 'launching' || phase === 'running' ? phase : 'idle';
}

/** A picture for an instance that was given none. The same name always gets the same one. */
const sceneFor = (name: string): Scene => SCENES[[...name].reduce((sum, c) => (sum * 31 + c.codePointAt(0)!) >>> 0, 7) % SCENES.length]!;

const versionOf = (i: Pick<Instance, 'mc' | 'loader' | 'loaderVersion'>) =>
  i.loader === 'vanilla' ? i.mc : `${i.mc} ${LOADER_NAMES[i.loader]}${i.loaderVersion ? ` ${i.loaderVersion}` : ''}`;

const showInstance = (i: Instance) => `${i.name} (${i.id}), Minecraft ${versionOf(i)}`;

function needsYes(c: Context, what: string): void {
  if (!c.options.yes) throw new UsageError(`${what} Add --yes to go ahead.`);
}

/** Says how far along an install is, a line at each quarter. They can take minutes, and silence looks like being stuck. */
async function reportJobs({ client, io }: Context, ours: (job: Job) => boolean): Promise<void> {
  const said = new Map<string, number>();
  await client.watch(['job'], (event) => {
    if (event.name !== 'job' || event.payload.state !== 'running' || !ours(event.payload)) return;
    const { id, title, pct } = event.payload;
    const quarter = Math.min(3, Math.floor(pct / 25));
    if (quarter > (said.get(id) ?? 0)) io.err(`${title}: ${quarter * 25}%`);
    said.set(id, Math.max(quarter, said.get(id) ?? 0));
  });
}

const builtText = (project: StudioProject) => (project.built ? `${when(project.built.at)}, ${project.built.ok ? 'worked' : "didn't build"}` : undefined);

/** How a build went, with what the compiler found. */
function buildText(name: string, build: StudioBuild): string {
  const found = build.problems.map((p) => `${p.file || name}${p.line ? `:${p.line}` : ''}: ${p.error ? 'error' : 'remark'}: ${p.text}`);
  const mistakes = build.problems.filter((p) => p.error).length;
  const summary = build.ok
    ? `Built ${name} in ${build.seconds} s and put ${build.file} into its instance.`
    : `${name} didn't build: ${mistakes} ${mistakes === 1 ? 'mistake' : 'mistakes'}.`;
  return [...found, summary].join('\n');
}

const OUTCOMES: Record<StudioOutcome, (name: string) => string> = {
  loaded: (name) => `${name} loaded: the game got to its title screen with the mod in it.`,
  crashed: (name) => `The game crashed with ${name} in it.`,
  ignored: (name) => `The game started, but without ${name}: it didn't take the file for a mod.`,
  closed: (name) => `The game closed before it said whether ${name} loaded.`,
  timeout: (name) => `The game didn't say in time whether ${name} loaded.`,
};

const WORLDS: Record<StudioWorldOutcome, (name: string, tests: StudioWorldCase[]) => string> = {
  passed: (name, tests) => `${name} passed its tests in a world: ${tests.filter((t) => t.ok).length} of ${tests.length}.`,
  failed: (name, tests) => `${name} failed its tests in a world: ${tests.filter((t) => !t.ok).length} of ${tests.length} didn't pass.`,
  crashed: (name) => `The server crashed with ${name} in it, before it had run the tests.`,
  timeout: (name) => `The server didn't finish the tests of ${name} in time, and was stopped.`,
  none: (name) => `The server ran no tests of ${name}. Tests are methods marked @GameTest in classes under src/test/java.`,
};

const logText = (line: LogLine) => `${line.time} ${line.level.padEnd(5)} ${line.text}`;

const keyText = (key: StudioKey) => (key.set
  ? `There is a key, ending in ${key.hint ?? '…'}. It is kept ${key.kept === 'keychain' ? "encrypted with the system's keychain" : 'in a file that only you can read'}.`
  : 'There is no Anthropic API key yet. "xlmc studio key set" adds one.');

const thousands = (n: number) => n.toLocaleString('en-US');
/** What a run used of the player's Anthropic account. */
function usageText({ turns, input, output, cacheRead, cacheWrite }: StudioRun['usage']): string {
  const read = input + cacheRead + cacheWrite;
  return `The model was asked ${turns} ${turns === 1 ? 'time' : 'times'}: ${thousands(read)} tokens in${cacheRead ? `, ${thousands(cacheRead)} of them from the cache` : ''}, and ${thousands(output)} out.`;
}

/** A step as a line or two: what the AI is doing, and how it went once that is worth a line. */
function stepLines(step: StudioStep, before: StudioStep | undefined): string[] {
  if (step.tool === 'note') return before ? [] : [`· ${step.title}`];
  const lines = before && before.title === step.title ? [] : [step.title];
  const ended = step.state !== 'running' && before?.state !== step.state;
  if (ended && step.result && (step.state === 'failed' || step.tool === 'build' || step.tool === 'test_in_game')) lines.push(`  ${step.result}`);
  return lines;
}

const RUN_ENDS: Record<StudioRun['state'], string> = { running: 'The AI is still working on it.', done: 'Done.', failed: "It didn't work out.", stopped: 'It was stopped.' };

/** A run in words: what was asked, what the AI did, and what it said. */
function runText(run: StudioRun, steps: boolean): string {
  const seconds = Math.round(((run.ended ?? Date.now()) - run.started) / 1000);
  return [
    ...(steps ? [`Asked ${when(run.started)}: ${run.prompt}`, ...run.steps.flatMap((step) => stepLines(step, undefined)), ''] : []),
    ...(run.answer ? [run.answer, ''] : []),
    ...(run.error ? [run.error] : []),
    `${RUN_ENDS[run.state]} ${run.model}, ${seconds < 90 ? `${seconds} s` : duration(seconds)}. ${usageText(run.usage)}`,
  ].join('\n');
}

/** How many lines at the start of a batch are already at the end of what was printed. */
function overlap(printed: LogLine[], batch: LogLine[]): number {
  const equal = (a: LogLine, b: LogLine) => a.time === b.time && a.level === b.level && a.text === b.text;
  for (let count = Math.min(printed.length, batch.length); count > 0; count--) {
    if (batch.slice(0, count).every((line, i) => equal(line, printed[printed.length - count + i]!))) return count;
  }
  return 0;
}

/** Reads a setting's value from what was typed, going by the value it has now. */
function settingValue(key: string, typed: string, now: unknown): unknown {
  if (typeof now === 'boolean') {
    if (/^(true|on|yes)$/i.test(typed)) return true;
    if (/^(false|off|no)$/i.test(typed)) return false;
    throw new UsageError(`${key} is on or off.`);
  }
  if (typeof now === 'number') return number(typed, key);
  if (Array.isArray(now)) return typed.split(',').map((item) => item.trim()).filter(Boolean);
  return typed;
}

/** Settings as lines. One that is empty is still shown, so it can be seen that it is there. */
const showSettings = (settings: object) =>
  facts(Object.entries(settings).map(([key, value]): [string, string] => [key, (Array.isArray(value) ? value.join(', ') : String(value)) || '-']));

/** One JSON value for each word that is one, and the word itself where it isn't. */
const jsonOrText = (typed: string): unknown => {
  try {
    return JSON.parse(typed);
  } catch {
    return typed;
  }
};

/** The commands under the headings they have in the help. */
export const SECTIONS: [title: string, commands: Record<string, Command>][] = [
  ['The launcher', {
    status: command({
      about: 'Shows what the launcher is doing',
      run: async ({ api, client }) => {
        const s = await api.snapshot();
        const name = (id?: string) => s.instances.find((i) => i.id === id)?.name;
        return {
          version: client.hello.version,
          build: s.version,
          // One from before there was a launcher without a window doesn't say, and is the desktop app.
          window: client.hello.window !== false,
          gameDir: s.gameDir,
          account: s.accounts.find((a) => a.active)?.name ?? null,
          instances: s.instances.length,
          games: s.sessions.filter((x) => x.phase !== 'ended').map((x) => ({
            instance: x.instanceId, name: name(x.instanceId), phase: x.phase, step: x.title, pct: x.pct, startedAt: x.startedAt,
          })),
          jobs: s.jobs.map((j) => ({ id: j.id, title: j.title, instance: j.instanceId, pct: j.pct, state: j.state })),
        };
      },
      show: (s) => [
        facts([
          ['XLauncher', s.build],
          ['Runs', s.window ? 'as the desktop app' : 'in the background, without its window'],
          ['Game folder', s.gameDir], ['Signed in as', s.account ?? 'nobody, so games run as a demo'], ['Instances', s.instances],
        ]),
        ...s.games.map((g) => (g.phase === 'running' ? `${g.name} is running.` : `${g.name} is starting: ${g.step}, ${g.pct}%.`)),
        ...s.jobs.map((j) => `${j.title} is being installed: ${j.pct}%${j.state === 'paused' ? ', paused while a game runs' : ''}.`),
      ].join('\n'),
    }),
    'settings show': command({
      about: 'Lists the settings',
      run: async ({ api }) => (await api.snapshot()).settings,
      show: showSettings,
    }),
    'settings set': command({
      args: '<setting> <value>',
      about: 'Changes a setting',
      run: async ({ api, args: [key = '', typed = ''] }) => {
        const { settings } = await api.snapshot();
        if (!Object.hasOwn(settings, key)) throw new UsageError(`There is no setting called ${key}. These are the settings: ${Object.keys(settings).join(', ')}.`);
        const now = settings[key as keyof Settings];
        const value = settingValue(key, typed, now);
        if (!settingFits(key, value, now)) {
          const choices = Object.hasOwn(CHOICES, key) ? CHOICES[key as keyof typeof CHOICES] : undefined;
          throw new UsageError(choices ? `${key} is one of ${choices.join(', ')}.` : `${typed} doesn't work for ${key}.`);
        }
        await api.setSettings({ [key]: value });
        return { [key]: (await api.snapshot()).settings[key as keyof Settings] };
      },
      show: showSettings,
    }),
    serve: command({
      about: 'Runs the launcher right here, without a window, until it is stopped with Ctrl+C. Other commands do this by themselves when XLauncher is not open',
      serves: true,
      run: async () => undefined,
    }),
  }],

  ['Instances', {
    'instance list': command({
      about: 'Lists the instances, the one played last first',
      run: async ({ api }) => {
        const { instances, sessions } = await api.snapshot();
        return instances.map((i) => ({ ...i, state: stateOf(sessions, i.id) }));
      },
      show: (list) => table(
        ['ID', 'NAME', 'MINECRAFT', 'LAST PLAYED', 'STATE'],
        list.map((i) => [i.id, i.name, versionOf(i), when(i.lastPlayed), i.state === 'idle' ? '' : i.state]),
      ),
    }),
    'instance show': command({
      args: '<instance>',
      about: 'Shows one instance and where its files are',
      run: async ({ api, args: [typed = ''] }) => {
        const instance = await findInstance(api, typed);
        const [{ sessions }, paths] = await Promise.all([api.snapshot(), api.instancePaths(instance.id)]);
        return { ...instance, state: stateOf(sessions, instance.id), paths };
      },
      show: (i) => facts([
        ['Name', i.name], ['Id', i.id], ['Minecraft', versionOf(i)], ['State', i.state], ['Memory', `${i.ram} GB`],
        ['Java', i.java === 'auto' && i.javaMajor ? `auto, Java ${i.javaMajor}` : i.java], ['Window', i.window],
        ['Java arguments', i.jvmArgs], ['Game arguments', i.gameArgs], ['Modpack', i.pack?.title], ['Pinned', i.pinned ? 'yes' : undefined],
        ['Created', when(i.created)], ['Last played', when(i.lastPlayed)], ['Played for', i.playtime >= 60 ? duration(i.playtime) : undefined],
        ...i.paths.filter((p) => p.exists && !p.shared).map((p): [string, string] => [p.label, p.path]),
      ]),
    }),
    'instance create': command({
      args: '<name>',
      about: 'Makes a new instance',
      options: {
        mc: '<version> The Minecraft version, such as 1.21.4, or "latest" for the newest release',
        loader: `<loader> ${LOADERS.join(', ')}. Without it the instance is vanilla`,
        'loader-version': "<version> A build of the mod loader. Without it the first launch picks the recommended one",
        ram: '<GB> Memory for the game. Without it, what the settings say',
        scene: `<scene> Its picture: ${SCENES.join(', ')}`,
      },
      run: async ({ api, io, args: [name = ''], options }) => {
        if (!options.mc) throw new UsageError('Say which Minecraft version with --mc, such as --mc 1.21.4 or --mc latest.');
        const loader = oneOf(options.loader, LOADERS, '--loader') ?? 'vanilla';
        const scene = oneOf(options.scene, SCENES, '--scene') ?? sceneFor(name);
        const ram = number(options.ram, '--ram');
        // The list comes from Mojang. Without it a version that was named is taken as it is, and the launch will say if it is wrong.
        const versions = await api.versions().catch((error: unknown) => {
          if (options.mc === 'latest') throw error;
          io.err(`Couldn't check that there is a Minecraft ${options.mc}, because the list of versions can't be read right now.`);
          return undefined;
        });
        const mc = !versions ? options.mc : options.mc === 'latest' ? versions.find((v) => v.type === 'release')?.id : versions.find((v) => v.id === options.mc)?.id;
        if (!mc) throw new Error(`There is no Minecraft version ${options.mc}. "xlmc version list" shows them.`);
        if (loader !== 'vanilla') {
          // Without the network this can't be known, and the launch will say so if it matters.
          const info = await api.versionInfo(mc).catch(() => undefined);
          if (info && !info.loaders[loader] && !info.loadersUnknown) throw new Error(`${LOADER_NAMES[loader]} has no build for Minecraft ${mc}.`);
        }
        return api.createInstance({ name, mc, loader, loaderVersion: options['loader-version'], scene, ram: ram ?? (await api.snapshot()).settings.ram });
      },
      show: (i) => `Made ${showInstance(i)}.`,
    }),
    'instance set': command({
      args: '<instance>',
      about: 'Changes an instance',
      options: {
        name: '<name> A new name',
        ram: '<GB> Memory for the game',
        java: '<runtime> "auto", or the id of a runtime from "xlmc java list"',
        window: '<size> "default", "fullscreen", or a size such as 1280x720',
        'jvm-args': '<arguments> For Java. Write --jvm-args=-Xss4m when they start with a dash',
        'game-args': '<arguments> For Minecraft',
        scene: `<scene> Its picture: ${SCENES.join(', ')}`,
        pin: 'Keep it above the others',
        unpin: 'Stop keeping it above the others',
      },
      run: async ({ api, args: [typed = ''], options }) => {
        const instance = await findInstance(api, typed);
        if (options.pin && options.unpin) throw new UsageError('Give --pin or --unpin, not both.');
        if (options.window !== undefined && !WINDOW_SIZE.test(options.window)) {
          throw new UsageError('--window is default, fullscreen, or a size such as 1280x720.');
        }
        if (options.java !== undefined && options.java !== 'auto' && !(await api.runtimes()).some((r) => r.id === options.java)) {
          throw new Error(`There is no Java runtime with the id ${options.java}. "xlmc java list" shows them.`);
        }
        const patch: InstancePatch = {
          name: options.name,
          ram: number(options.ram, '--ram'),
          java: options.java,
          window: options.window as WindowSize | undefined,
          jvmArgs: options['jvm-args'],
          gameArgs: options['game-args'],
          scene: oneOf(options.scene, SCENES, '--scene'),
          pinned: options.pin ? true : options.unpin ? false : undefined,
        };
        if (!Object.values(patch).some((value) => value !== undefined)) throw new UsageError('Say what to change. "xlmc instance set --help" lists what can be.');
        await api.updateInstance(instance.id, patch);
        return findInstance(api, instance.id);
      },
      show: (i) => `Changed ${showInstance(i)}.`,
    }),
    'instance copy': command({
      args: '<instance>',
      about: 'Makes a copy of an instance',
      options: { worlds: 'Copy its worlds too' },
      run: async ({ api, args: [typed = ''], options }) => api.duplicateInstance((await findInstance(api, typed)).id, options.worlds === true),
      show: (i) => `Made ${showInstance(i)}.`,
    }),
    'instance delete': command({
      args: '<instance>',
      about: 'Deletes an instance for good',
      options: { yes: 'Go ahead. Nothing is deleted without it' },
      run: async (c) => {
        const instance = await findInstance(c.api, c.args[0] ?? '');
        needsYes(c, `This deletes ${instance.name} with its mods, worlds, backups and screenshots for good.`);
        await c.api.deleteInstance(instance.id);
        return { deleted: instance.id, name: instance.name };
      },
      show: ({ name }) => `Deleted ${name}.`,
    }),
  }],

  ['Playing', {
    launch: command({
      args: '<instance>',
      about: 'Starts the game. Downloads what is missing first',
      options: {
        world: '<world> Open this world straight away',
        server: '<address> Join this server straight away',
        wait: 'Stay until the game has closed',
      },
      run: async (c) => {
        const { api, client, options } = c;
        const instance = await findInstance(api, c.args[0] ?? '');
        if (options.world && options.server) throw new UsageError('Give --world or --server, not both.');
        const world = options.world === undefined ? undefined : (await findWorld(api, instance, options.world)).id;
        if ((world || options.server) && !(await api.worlds(instance.id)).quickPlay) {
          throw new Error(`Minecraft ${instance.mc} can't open a world or a server by itself. That takes 1.20 or newer.`);
        }

        const seen: { session?: Session; ended?: () => void } = {};
        let step = '';
        await client.watch(['session'], (event) => {
          if (event.name !== 'session' || event.payload.instanceId !== instance.id) return;
          seen.session = event.payload;
          if (event.payload.phase === 'launching' && event.payload.title !== step) c.io.err((step = event.payload.title));
          if (event.payload.phase === 'ended') seen.ended?.();
        });
        const latest = () => seen.session;

        await api.launch(instance.id, world || options.server ? { world, server: options.server } : undefined);
        // A game that was running already sends nothing new.
        seen.session ??= (await api.snapshot()).sessions.find((s) => s.instanceId === instance.id);
        if (options.wait && latest()?.phase !== 'ended') {
          await Promise.race([new Promise<void>((done) => (seen.ended = done)), client.closed]);
        }
        const session = latest();
        if (!session) throw new Error(`${instance.name} didn't start.`);
        if (options.wait && session.phase !== 'ended') throw new Error('XLauncher closed, so nobody knows how the game ended.');
        if (session.error) c.failed = true;
        return {
          instance: instance.id, name: instance.name, phase: session.phase,
          demo: session.demo ?? false, exitCode: session.exitCode ?? null, error: session.error ?? null,
        };
      },
      show: (r) => r.error
        ?? (r.phase === 'ended' ? `${r.name} has closed.` : `${r.name} is running${r.demo ? ' as a demo, because nobody is signed in' : ''}.`),
    }),
    stop: command({
      args: '<instance>',
      about: 'Closes the game, or cancels a launch',
      run: async ({ api, args: [typed = ''] }) => {
        const instance = await findInstance(api, typed);
        const state = stateOf((await api.snapshot()).sessions, instance.id);
        if (state !== 'idle') await api.stop(instance.id);
        return { instance: instance.id, name: instance.name, was: state };
      },
      show: (r) => (r.was === 'idle' ? `${r.name} isn't running.` : r.was === 'running' ? `Closing ${r.name}.` : `Cancelled the launch of ${r.name}.`),
    }),
    logs: command({
      args: '<instance>',
      about: "Prints the game's log. It is the log of the game that is running, or else of the last one",
      options: {
        follow: 'Keep printing new lines until the game closes. With --json, each line is one JSON value',
        level: `<level> Only lines that are at least this serious: ${LEVELS.join(', ')}`,
      },
      run: async (c) => {
        const { api, client, options, io } = c;
        const instance = await findInstance(api, c.args[0] ?? '');
        const least = LEVELS.indexOf(oneOf(options.level, LEVELS, '--level') ?? 'DEBUG');
        const wanted = (lines: LogLine[]) => lines.filter((line) => LEVELS.indexOf(line.level) >= least);
        if (!options.follow) return wanted(await api.log(instance.id));

        const print = (lines: LogLine[]) => wanted(lines).forEach((line) => io.out(options.json ? JSON.stringify(line) : logText(line)));
        let printed: LogLine[] | undefined;
        let ended: () => void = () => {};
        const over = new Promise<void>((done) => (ended = done));
        await client.watch(['log', 'session'], (event) => {
          if (event.name === 'session' && event.payload.instanceId === instance.id && event.payload.phase === 'ended') ended();
          // Lines that came before the first answer are in that answer too.
          if (event.name !== 'log' || event.payload.instanceId !== instance.id || !printed) return;
          // And so can the first ones after it be, because lines are sent on a moment after they are kept.
          print(event.payload.lines.slice(overlap(printed, event.payload.lines)));
          printed = [];
        });
        const live = stateOf((await api.snapshot()).sessions, instance.id) !== 'idle';
        printed = await api.log(instance.id);
        print(printed);
        if (!live) return undefined;
        await Promise.race([over, client.closed]);
        // The last lines are sent on just after the game is reported closed.
        await Promise.race([pause(300), client.closed]);
        return undefined;
      },
      show: (lines) => (lines ?? []).map(logText).join('\n'),
    }),
  }],

  ['Worlds', {
    'world list': command({
      args: '<instance>',
      about: 'Lists the worlds and servers of an instance',
      run: async ({ api, args: [typed = ''] }) => api.worlds((await findInstance(api, typed)).id),
      show: ({ worlds, servers }) => table(
        ['ID', 'NAME', 'KIND', 'LAST PLAYED', 'LAST BACKUP'],
        [...worlds, ...servers].map((w) => [w.id, w.name, w.kind, when(w.lastPlayed), when(w.lastBackup)]),
      ),
    }),
    'world show': command({
      args: '<instance> <world>',
      about: 'Shows what a world says about itself',
      run: async ({ api, args: [typed = '', world = ''] }) => {
        const instance = await findInstance(api, typed);
        return api.worldDetails(instance.id, (await findWorld(api, instance, world)).id);
      },
      show: (w) => facts([
        ['Folder', w.path], ['Seed', w.seed], ['Saved by', w.version && `Minecraft ${w.version}`], ['Difficulty', w.difficulty && `${w.difficulty}${w.locked ? ', locked' : ''}`],
        ['Cheats', w.cheats === undefined ? undefined : w.cheats ? 'on' : 'off'], ['Open for', w.age === undefined ? undefined : duration(w.age)],
        ['Spawn', w.spawn && `${w.spawn.x}, ${w.spawn.y}, ${w.spawn.z}`], ['Game', w.brands.join(', ')],
        ['Mods', w.mods.length || undefined], ['Data packs', w.packs.join(', ')], ['Players', w.players.length || undefined],
        ['Readable', w.readable ? undefined : 'no, its level.dat is damaged'],
      ]),
    }),
    'world backup': command({
      args: '<instance> <world>',
      about: 'Copies a world to the backups of its instance',
      run: async ({ api, args: [typed = '', world = ''] }) => {
        const instance = await findInstance(api, typed);
        return { path: await api.backupWorld(instance.id, (await findWorld(api, instance, world)).id) };
      },
      show: ({ path }) => `Copied to ${path}`,
    }),
  }],

  ['Mods, resource packs and shaders', {
    'content list': command({
      args: '<instance>',
      about: 'Lists what is installed in an instance',
      options: {
        kind: `<kind> Only ${KINDS.join(', ')}`,
        updates: 'Ask Modrinth which of them have something newer',
      },
      run: async ({ api, args: [typed = ''], options }) => {
        const { id } = await findInstance(api, typed);
        const kind = oneOf(options.kind, KINDS, '--kind');
        return (await Promise.all((kind ? [kind] : KINDS).map((k) => (options.updates ? api.checkUpdates(id, k) : api.content(id, k))))).flat();
      },
      show: (items, { options }) => table(
        ['FILE', 'NAME', 'VERSION', 'KIND', 'ON', ...(options.updates ? ['UPDATE'] : [])],
        items.map((i) => [i.file, i.name, i.version, KIND_NAMES[i.kind], i.enabled ? 'yes' : 'no', ...(options.updates ? [i.update?.version] : [])]),
      ),
    }),
    'content install': command({
      args: '<instance> <project>...',
      about: 'Installs projects from Modrinth, each with what it needs. A project is named by its id or by the name in its address',
      run: async (c) => {
        const { api, args: [typed = '', ...projects] } = c;
        const instance = await findInstance(api, typed);
        const installed: { id: string; slug: string; title: string; type: ProjectType }[] = [];
        await reportJobs(c, (job) => job.instanceId === undefined || job.instanceId === instance.id);
        for (const ref of projects) {
          const project = await api.project(ref);
          if (project.type === 'modpack') throw new Error(`${project.title} is a modpack. "xlmc pack install ${ref}" makes an instance from it.`);
          await api.installProject(project, instance.id);
          installed.push({ id: project.id, slug: project.slug, title: project.title, type: project.type });
        }
        return installed;
      },
      show: (installed) => installed.map((p) => `Installed ${p.title}.`).join('\n'),
    }),
    'content add': command({
      args: '<instance> <file>...',
      about: 'Adds files from this computer',
      options: { kind: `<kind> What the files are: ${KINDS.join(', ')}. Needed for .zip files, which can be either of the last two` },
      run: async ({ api, path, args: [typed = '', ...files], options }) => {
        const { id } = await findInstance(api, typed);
        const jars = files.every((file) => /\.jar$/i.test(file));
        const kind = oneOf(options.kind, KINDS, '--kind') ?? (jars ? 'mod' : undefined);
        if (!kind) throw new UsageError('Say what the files are with --kind resourcepack or --kind shader.');
        return { added: await api.addLocalContent(id, kind, files.map(path)), kind };
      },
      show: ({ added }) => `Added ${added} file${added === 1 ? '' : 's'}.`,
    }),
    'content enable': command({
      args: '<instance> <file>',
      about: 'Switches a file on',
      run: (c) => toggle(c, true),
      show: ({ file }) => `${file} is on.`,
    }),
    'content disable': command({
      args: '<instance> <file>',
      about: 'Switches a file off without removing it',
      run: (c) => toggle(c, false),
      show: ({ file }) => `${file} is off.`,
    }),
    'content update': command({
      args: '<instance> [file]...',
      about: 'Updates what Modrinth has something newer for. That is everything, or only the files named',
      run: async ({ api, args: [typed = '', ...files] }) => {
        const instance = await findInstance(api, typed);
        const only = await Promise.all(files.map((file) => findContent(api, instance, file)));
        const updated: { file: string; kind: ContentKind; name: string; from: string; to: string }[] = [];
        for (const kind of KINDS) {
          const due = (await api.checkUpdates(instance.id, kind)).filter((i) => i.update && (!files.length || only.some((o) => o.kind === kind && o.file === i.file)));
          if (!due.length) continue;
          await api.updateContent(instance.id, kind, due.map((i) => i.file));
          updated.push(...due.map((i) => ({ file: i.file, kind, name: i.name, from: i.version, to: i.update!.version })));
        }
        return updated;
      },
      show: (updated) => (updated.length ? updated.map((u) => `Updated ${u.name} from ${u.from} to ${u.to}.`).join('\n') : 'Everything is up to date.'),
    }),
    'content remove': command({
      args: '<instance> <file>',
      about: 'Deletes a file from an instance',
      options: { yes: 'Go ahead. Nothing is deleted without it' },
      run: async (c) => {
        const instance = await findInstance(c.api, c.args[0] ?? '');
        const item = await findContent(c.api, instance, c.args[1] ?? '');
        needsYes(c, `This deletes ${item.file} from ${instance.name}.`);
        await c.api.removeContent(instance.id, item.kind, item.file);
        return { removed: item.file, kind: item.kind };
      },
      show: ({ removed }) => `Removed ${removed}.`,
    }),
  }],

  ['Modrinth', {
    search: command({
      args: '<text>...',
      about: 'Searches Modrinth, twenty results at a time',
      options: {
        type: `<type> What to look for: ${TYPES.join(', ')}. Mods, without it`,
        for: '<instance> Only what runs in this instance',
        mc: '<version> Only what runs on this Minecraft version',
        loader: `<loader> Only what runs on this mod loader: ${LOADERS.filter((l) => l !== 'vanilla').join(', ')}`,
        sort: `<order> ${SORTS.join(', ')}`,
        page: '<number> The page of results, counted from 1',
      },
      run: async ({ api, args, options }) => {
        const target = options.for === undefined ? undefined : await findInstance(api, options.for);
        const page = number(options.page, '--page') ?? 1;
        if (!Number.isInteger(page) || page < 1) throw new UsageError('--page is counted from 1.');
        return api.search({
          text: args.join(' '),
          type: oneOf(options.type, TYPES, '--type') ?? 'mod',
          mc: options.mc ?? target?.mc,
          loader: oneOf(options.loader, LOADERS, '--loader') ?? target?.loader,
          sort: oneOf(options.sort, SORTS, '--sort') ?? 'relevance',
          categories: [],
          offset: (page - 1) * 20,
        });
      },
      show: ({ hits, total }) => `${table(
        ['PROJECT', 'TITLE', 'BY', 'DOWNLOADS', 'ABOUT'],
        hits.map((p) => [p.slug, p.title, p.author, p.downloads, p.about.length > 60 ? `${p.about.slice(0, 59)}…` : p.about]),
      )}${total > hits.length ? `\n${total} in all.` : ''}`,
    }),
    'pack install': command({
      args: '<project>',
      about: 'Makes an instance from a modpack on Modrinth',
      run: async (c) => {
        const { api, args: [ref = ''] } = c;
        const project = await api.project(ref);
        if (project.type !== 'modpack') throw new Error(`${project.title} isn't a modpack. "xlmc content install" puts it in an instance.`);
        await reportJobs(c, (job) => job.projectId === project.id);
        const before = new Set((await api.snapshot()).instances.map((i) => i.id));
        await api.installProject(project);
        const made = (await api.snapshot()).instances.find((i) => !before.has(i.id) && i.pack?.projectId === project.id);
        if (!made) throw new Error(`${project.title} was installed, but its instance isn't in the list.`);
        return made;
      },
      show: (i) => `Made ${showInstance(i)}.`,
    }),
    'pack import': command({
      args: '<file>',
      about: 'Makes an instance from a .mrpack file',
      run: async (c) => {
        await reportJobs(c, (job) => job.projectId === undefined);
        return (await c.api.importPack(c.path(c.args[0] ?? '')))!;
      },
      show: (i) => `Made ${showInstance(i)}.`,
    }),
    'pack export': command({
      args: '<instance> <file>',
      about: 'Saves an instance as a .mrpack file',
      run: async ({ api, path, args: [typed = '', file = ''] }) => ({ path: await api.exportPack((await findInstance(api, typed)).id, path(file)) }),
      show: ({ path }) => `Saved to ${path}`,
    }),
  }],

  ['Minecraft and Java', {
    'version list': command({
      about: 'Lists the Minecraft versions, the newest first',
      options: { type: '<type> release, snapshot, old or all. Releases, without it' },
      run: async ({ api, options }) => {
        const type = oneOf(options.type, ['release', 'snapshot', 'old', 'all'], '--type') ?? 'release';
        return (await api.versions()).filter((v) => type === 'all' || (type === 'old' ? v.type.startsWith('old_') : v.type === type));
      },
      show: (versions) => table(['VERSION', 'TYPE', 'RELEASED'], versions.map((v) => [v.id, v.type, v.released.slice(0, 10)])),
    }),
    'version show': command({
      args: '<version>',
      about: 'Shows which Java and which mod loaders a Minecraft version takes',
      run: async ({ api, args: [mc = ''] }) => ({ id: mc, ...(await api.versionInfo(mc)) }),
      show: (v) => facts([
        ['Minecraft', v.id], ['Java', `${v.javaMajor}${v.javaInstalled ? ', installed' : ', downloaded at the first launch'}`],
        ['Mod loaders', `${LOADERS.filter((l) => l !== 'vanilla' && v.loaders[l]).map((l) => LOADER_NAMES[l]).join(', ') || 'none'}${v.loadersUnknown ? ', as far as could be checked' : ''}`],
      ]),
    }),
    'java list': command({
      about: 'Lists the Java runtimes the launcher knows',
      run: ({ api }) => api.runtimes(),
      show: runtimeTable,
    }),
    'java find': command({
      about: 'Looks through this computer for Java, then lists the runtimes',
      run: ({ api }) => api.findRuntimes(true),
      show: runtimeTable,
    }),
    'java add': command({
      args: '<path>',
      about: 'Adds a Java runtime. The path is of its folder, or of the java program in it',
      run: async ({ api, path, args: [typed = ''] }) => (await api.addRuntime(path(typed)))!,
      show: (r) => `Added Java ${r.major} (${r.id}).`,
    }),
    'java remove': command({
      args: '<runtime>',
      about: 'Forgets a runtime that was added by hand',
      run: async ({ api, args: [id = ''] }) => {
        if (!(await api.runtimes()).some((r) => r.id === id)) throw new Error(`There is no Java runtime with the id ${id}. "xlmc java list" shows them.`);
        await api.removeRuntime(id);
        return { removed: id };
      },
      show: ({ removed }) => `Removed ${removed}.`,
    }),
  }],

  ['Studio', {
    'studio list': command({
      about: 'Lists the mods that are being made in Studio, the newest first',
      run: async ({ api }) => {
        const [projects, { instances }] = await Promise.all([api.studioProjects(), api.snapshot()]);
        return projects.map((p) => ({ ...p, instance: instances.find((i) => i.id === p.instanceId)?.name ?? null }));
      },
      show: (projects) => (projects.length
        ? table(['ID', 'NAME', 'FOR', 'LAST BUILD'], projects.map((p) => [p.id, p.name, p.instance ?? 'an instance that is gone', builtText(p)]))
        : 'Nothing is being made yet. "xlmc studio new" starts a mod.'),
    }),
    'studio new': command({
      args: '<name>',
      about: 'Starts a mod for an instance. It does nothing yet, but builds and loads',
      options: { instance: '<instance> The instance to build it for and try it in. It has to use Fabric, on Minecraft 26.1 or newer' },
      run: async ({ api, args: [name = ''], options }) => {
        if (!options.instance) throw new UsageError('Say which instance it is for with --instance.');
        const instance = await findInstance(api, options.instance);
        return { ...(await api.createStudioProject({ name, instanceId: instance.id })), instance: instance.name };
      },
      show: (p) => `Started ${p.name} (${p.id}) for ${p.instance}.\nIts files are in ${p.folder}`,
    }),
    'studio show': command({
      args: '<project>',
      about: 'Shows one project and where its files are',
      run: async ({ api, args: [typed = ''] }) => {
        const project = await findProject(api, typed);
        const instance = (await api.snapshot()).instances.find((i) => i.id === project.instanceId);
        return { ...project, instance: instance?.name ?? null, mc: instance?.mc ?? null };
      },
      show: (p) => facts([
        ['Name', p.name], ['ID', p.id], ['Mod ID', p.modId],
        ['For', p.instance ? `${p.instance}, Minecraft ${p.mc}` : 'an instance that is gone'],
        ['Last build', builtText(p)], ['Files', p.folder],
      ]),
    }),
    'studio build': command({
      args: '<project>',
      about: 'Builds a mod and puts it into its instance',
      run: async (c) => {
        const project = await findProject(c.api, c.args[0] ?? '');
        await reportJobs(c, (job) => job.title === `Building ${project.name}`);
        const build = await c.api.buildStudioProject(project.id);
        if (!build.ok) c.failed = true;
        return { project: project.id, name: project.name, ...build };
      },
      show: (b) => buildText(b.name, b),
    }),
    'studio test': command({
      args: '<project>',
      about: 'Builds a mod, starts its instance and waits for the game to say whether the mod loaded. The game is closed again after that',
      options: {
        keep: 'Leave the game open',
        timeout: '<seconds> How long to wait for the game to say so. 180 when left out',
      },
      run: async (c) => {
        const project = await findProject(c.api, c.args[0] ?? '');
        const timeout = number(c.options.timeout, '--timeout');
        let step = '';
        await c.client.watch(['session'], (event) => {
          if (event.name === 'session' && event.payload.instanceId === project.instanceId && event.payload.phase === 'launching' && event.payload.title !== step) {
            c.io.err((step = event.payload.title));
          }
        });
        c.io.err(`Building ${project.name}`);
        const test = await c.api.testStudioProject(project.id, { keep: c.options.keep, timeout });
        if (test.outcome !== 'loaded') c.failed = true;
        return { project: project.id, name: project.name, ...test };
      },
      show: (t) => [
        t.outcome ? OUTCOMES[t.outcome](t.name) : buildText(t.name, t.build),
        ...t.log.map(logText),
      ].join('\n'),
    }),
    'studio worldtest': command({
      args: '<project>',
      about: "Builds a mod and its tests, and has a Minecraft server without a window run the tests in a world of its own. It needs Fabric API in the instance, and your agreement to Minecraft's EULA: xlmc settings set studioEula true",
      options: { timeout: '<seconds> How long the server may take. 300 when left out' },
      run: async (c) => {
        const project = await findProject(c.api, c.args[0] ?? '');
        await reportJobs(c, (job) => job.studioId === project.id);
        const test = await c.api.testStudioWorld(project.id, { timeout: number(c.options.timeout, '--timeout') });
        if (test.outcome !== 'passed') c.failed = true;
        return { project: project.id, name: project.name, ...test };
      },
      show: (t) => [
        ...(t.outcome ? [] : [buildText(t.name, t.build)]),
        ...t.tests.map((test) => `${test.ok ? 'passed' : test.required ? 'FAILED' : 'failed'}  ${test.name}${test.message ? `\n        ${test.message}` : ''}`),
        ...t.problems.map((p) => `${p.file || t.name}${p.line ? `:${p.line}` : ''}: ${p.error ? 'error' : 'remark'}: ${p.text}`),
        ...t.log.map(logText),
        ...(t.outcome ? [WORLDS[t.outcome](t.name, t.tests)] : t.build.ok ? [`The tests of ${t.name} didn't build, so no server was started.`] : []),
      ].join('\n'),
    }),
    'studio delete': command({
      args: '<project>',
      about: 'Deletes a project and its files for good. What it put into the instance stays there',
      options: { yes: 'Go ahead. Nothing is deleted without it' },
      run: async (c) => {
        const project = await findProject(c.api, c.args[0] ?? '');
        needsYes(c, `This deletes ${project.name} and everything in ${project.folder} for good.`);
        await c.api.deleteStudioProject(project.id);
        return { deleted: project.id, name: project.name };
      },
      show: ({ name }) => `Deleted ${name}.`,
    }),
    'studio key': command({
      about: 'Says whether the AI has an Anthropic API key to work with. The key itself is never shown',
      run: ({ api }) => api.studioKey(),
      show: keyText,
    }),
    'studio key set': command({
      about: "Gives the AI an Anthropic API key to work with, from console.anthropic.com. The key is typed or pasted when asked for, or piped in. It isn't part of the command, so it stays out of the shell's history",
      run: async ({ api, io }) => {
        if (!io.secret) throw new Error("This xlmc can't ask for a key.");
        const key = await io.secret('Anthropic API key: ');
        if (!key) throw new UsageError('No key was given.');
        return api.setStudioKey(key);
      },
      show: keyText,
    }),
    'studio key check': command({
      about: 'Asks Anthropic whether the key works and whether the model in the settings is there. This costs nothing',
      run: async (c) => {
        const check = await c.api.checkStudioKey();
        if (!check.ok) c.failed = true;
        return check;
      },
      show: (check) => (check.ok ? `The key works, and ${check.model} is there.` : check.problem ?? "The key doesn't work."),
    }),
    'studio key remove': command({
      about: 'Removes the key from this computer',
      run: async ({ api }) => {
        await api.clearStudioKey();
        return { removed: true };
      },
      show: () => 'The key is gone from this computer.',
    }),
    'studio ask': command({
      args: '<project> <request>...',
      about: 'Has the AI make what is asked for in a project. It writes the files, builds the mod, tries it in the game and fixes what goes wrong, and says what it is doing until it is done. Ctrl+C stops it. This uses the Anthropic API key, and costs what Anthropic charges for it',
      options: {
        model: '<model> Another Claude model than the one in the settings, which is studioModel, for this time only',
        effort: `<effort> How much the AI thinks before it acts: ${STUDIO_EFFORTS.join(', ')}. More is slower and costs more. medium when left out`,
        'no-wait': 'Come back as soon as it has started. "xlmc studio answer" shows how it is getting on',
      },
      run: async (c) => {
        const [typed = '', ...words] = c.args;
        const project = await findProject(c.api, typed);
        const effort = oneOf(c.options.effort, STUDIO_EFFORTS, '--effort');
        const start = () => c.api.startStudioRun(project.id, words.join(' '), { model: c.options.model, effort });
        if (c.options['no-wait']) return start();

        let ended: (run: StudioRun) => void = () => {};
        const over = new Promise<StudioRun>((done) => (ended = done));
        const seen = new Map<string, StudioStep>();
        const follow = (event: StudioRunEvent) => {
          if (event.type === 'run' && event.run.state !== 'running') ended(event.run);
          if (event.type !== 'step') return;
          stepLines(event.step, seen.get(event.step.id)).forEach((line) => c.io.err(line));
          seen.set(event.step.id, event.step);
        };
        // What it does before the answer to "start" is here is kept until it is known which run is ours.
        let ours: string | undefined;
        const early: StudioRunEvent[] = [];
        await c.client.watch(['studioRun'], (event) => {
          if (event.name !== 'studioRun' || event.payload.projectId !== project.id) return;
          if (!ours) early.push(event.payload);
          else if (event.payload.runId === ours) follow(event.payload);
        });
        const run = await start();
        c.io.err(`${run.model} is working on ${project.name}. Ctrl+C stops it.`);
        ours = run.id;
        early.filter((event) => event.runId === ours).forEach(follow);
        const calledOff = c.io.interrupted?.(() => {
          c.io.err('Stopping it.');
          void c.api.stopStudioRun(project.id).catch(() => {});
        });
        const last = await Promise.race([over, c.client.closed.then(() => undefined)]);
        calledOff?.();
        if (!last) throw new Error('XLauncher closed before the AI was done.');
        if (last.state !== 'done') c.failed = true;
        return last;
      },
      show: (run) => (run.state === 'running' ? `${run.model} started on it. "xlmc studio answer" shows how it is getting on.` : runText(run, false)),
    }),
    'studio answer': command({
      args: '<project>',
      about: 'Shows what the AI was last asked for in a project, what it did and what it said. While it is still working, how far it has got',
      run: async (c) => {
        const project = await findProject(c.api, c.args[0] ?? '');
        const run = await c.api.studioRun(project.id);
        if (run && run.state !== 'done' && run.state !== 'running') c.failed = true;
        return { name: project.name, run };
      },
      show: ({ name, run }) => (run ? runText(run, true) : `The AI hasn't been asked for anything in ${name} yet. "xlmc studio ask" does that.`),
    }),
    'studio stop': command({
      args: '<project>',
      about: 'Stops the AI that is working on a project. What it made so far stays in the project',
      run: async (c) => {
        const project = await findProject(c.api, c.args[0] ?? '');
        const was = (await c.api.studioRun(project.id))?.state === 'running';
        if (was) await c.api.stopStudioRun(project.id);
        return { project: project.id, name: project.name, stopped: was };
      },
      show: ({ name, stopped }) => (stopped ? `Stopped the AI that was working on ${name}.` : `The AI isn't working on ${name}.`),
    }),
  }],

  ['Accounts', {
    'account list': command({
      about: 'Lists the Microsoft accounts that are signed in',
      run: async ({ api }) => (await api.snapshot()).accounts.map(({ id, name, active }) => ({ id, name, active })),
      show: (accounts) => (accounts.length
        ? table(['NAME', 'ID', 'IN USE'], accounts.map((a) => [a.name, a.id, a.active ? 'yes' : '']))
        : 'Nobody is signed in, so games run as a demo.'),
    }),
    'account add': command({
      about: "Signs in to a Microsoft account. Prints a code to enter on Microsoft's page, then waits for that",
      run: async ({ api, client, io }) => {
        let finish: (outcome: SignInEvent) => void = () => {};
        const finished = new Promise<SignInEvent>((done) => (finish = done));
        await client.watch(['signIn'], (event) => {
          if (event.name === 'signIn' && event.payload.state !== 'waiting') finish(event.payload);
        });
        const { code, url } = await api.startSignIn();
        io.err(`Open ${url} and enter the code ${code}`);
        const outcome = await Promise.race([finished, client.closed.then(() => undefined)]);
        if (!outcome) throw new Error('XLauncher closed before the sign-in was done.');
        if (outcome.state !== 'done') throw new Error(outcome.state === 'failed' ? outcome.message : 'The sign-in was not finished.');
        // Without its window the launcher has no keychain, and says where the sign-in went instead.
        return { name: outcome.name, keptIn: client.hello.window === false ? join(client.dir, 'accounts.json') : null };
      },
      show: ({ name, keptIn }) => `Signed in as ${name}.${keptIn ? `\nThe sign-in is kept in ${keptIn}, which only you can read. The XLauncher window can use it too.` : ''}`,
    }),
    'account use': command({
      args: '<account>',
      about: 'Picks the account that games start with',
      run: async ({ api, args: [typed = ''] }) => {
        const account = pick((await api.snapshot()).accounts, typed, (a) => a.id, (a) => a.name, 'account', 'account list');
        await api.switchAccount(account.id);
        return { id: account.id, name: account.name };
      },
      show: ({ name }) => `Games now start as ${name}.`,
    }),
    'account remove': command({
      args: '<account>',
      about: 'Signs an account out',
      run: async ({ api, args: [typed = ''] }) => {
        const account = pick((await api.snapshot()).accounts, typed, (a) => a.id, (a) => a.name, 'account', 'account list');
        await api.signOut(account.id);
        return { id: account.id, name: account.name };
      },
      show: ({ name }) => `Signed out ${name}.`,
    }),
  }],

  ['For other programs', {
    call: command({
      args: '<method> [argument]...',
      about: 'Calls any method of the launcher and prints what it answers. Each argument is JSON, or plain text where it is not',
      run: ({ client, args: [method = '', ...typed] }) => client.request(method, typed.map(jsonOrText)),
    }),
    watch: command({
      args: '[event]...',
      about: `Prints events as they happen. Each is one JSON value on a line. The events are ${EVENTS.join(', ')}, and without a name it is all of them`,
      run: async ({ client, io, args }) => {
        const names = args.map((name) => oneOf(name, EVENTS, 'An event')!);
        await client.watch(names, (event) => io.out(JSON.stringify(event)));
        await client.closed;
        return undefined;
      },
    }),
  }],
];

async function toggle({ api, args: [typed = '', file = ''] }: Context, on: boolean): Promise<{ file: string; kind: ContentKind; enabled: boolean }> {
  const instance = await findInstance(api, typed);
  const item = await findContent(api, instance, file);
  await api.toggleContent(instance.id, item.kind, item.file, on);
  return { file: item.file, kind: item.kind, enabled: on };
}

function runtimeTable(runtimes: Awaited<ReturnType<Api['runtimes']>>): string {
  return table(
    ['ID', 'JAVA', 'BUILD', 'FROM', 'PATH'],
    runtimes.map((r) => [r.id, `${r.major} ${r.arch}`, r.build, r.managed ? 'XLauncher' : r.found ? 'this computer' : 'added by hand', r.path]),
  );
}
