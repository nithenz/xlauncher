import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import { isAbsolute, join } from 'node:path';
import type {
  Api, ContentKind, Events, Instance, Job, LogLine, Project, Session, Settings, StudioBuild, StudioOutcome, StudioProject, StudioRun, StudioRunEvent,
  StudioRunOptions, StudioTest, StudioWorldTest, VersionInfo,
} from '@shared/types';
import { settingFits } from '@shared/settings';
import { LOADER_NAMES, LOADERS, STUDIO_EFFORTS, STUDIO_MODEL, STUDIO_PROMPT_LIMIT } from '@shared/types';
import { fromAccent } from './core/accents';
import { Accounts, type Vault } from './core/auth';
import * as content from './core/content';
import { exists, folderSize, plainName, readJson, writeJson } from './core/files';
import { ensureFiles, gate } from './core/http';
import { instanceHash } from './core/instance-hash';
import * as store from './core/instances';
import * as java from './core/java';
import { buildArguments, canQuickPlay, commandLines, nameParts, optionValue, prepare, TOKEN } from './core/launch';
import { instanceLibraries } from './core/libraries';
import { loaderSupports } from './core/loaders';
import { instancePaths } from './core/locations';
import { LogReader, parsePlain } from './core/logs';
import { versionJson, versionList } from './core/meta';
import { exportPack, importPack } from './core/modpack';
import * as modrinth from './core/modrinth';
import { paths, setRoot } from './core/paths';
import { work } from './core/studio/agent';
import { checkKey, openModel } from './core/studio/anthropic';
import { checkFiles, checkRegistered } from './core/studio/check';
import { codeOf } from './core/studio/decompile';
import * as studioBuild from './core/studio/fabric';
import { excerpt, judge } from './core/studio/judge';
import { StudioKeyStore } from './core/studio/key';
import * as studio from './core/studio/projects';
import { openReference, type Reference } from './core/studio/reference';
import { GAME_TEST, prepareServer, runWorldTests, sweepSource } from './core/studio/server';
import type { Workbench } from './core/studio/tools';
import * as visual from './core/studio/visual';
import { playerNames, worldChunks, worldDetails, worldFolder, worldSize } from './core/worlds';

interface Config {
  /** Older versions had an accent color, where there are themes now. */
  settings?: Partial<Settings> & { accent?: string };
  gameDir?: string;
  /** Written by the versions that had an accent that follows the world. */
  worldAccent?: true;
}

const DEFAULTS: Settings = {
  mode: 'default',
  theme: 'dark',
  adaptiveColors: true,
  corners: 'squared',
  compact: false,
  view: 'world',
  libraryTheme: 'worlds',
  sort: 'played',
  group: 'played',
  starredVersions: [],
  statusBar: false,
  ram: 4,
  jvmArgs: '',
  gameArgs: '',
  window: 'default',
  checkFiles: true,
  tray: true,
  openConsole: false,
  pauseDownloads: true,
  hideWhilePlaying: false,
  onboarded: false,
  studioModel: STUDIO_MODEL,
  studioEula: false,
};

const LOG_LIMIT = 5000;
/** How long a try of a mod waits for the game to say how it went, in seconds, when nothing else is asked for. */
const TEST_WAIT = 180;
/** How long a server may take to run a mod's tests in a world, in seconds, when nothing else is asked for. */
const WORLD_WAIT = 300;
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const EXTERNAL = ['microsoft.com', 'modrinth.com', 'minecraft.net', 'aka.ms', 'live.com', 'claude.com'];

/** What a dialog for opening files or folders is asked for. */
export interface PickOptions {
  title: string;
  properties: ('openFile' | 'openDirectory' | 'multiSelections' | 'createDirectory' | 'treatPackageAsDirectory')[];
  filters?: { name: string; extensions: string[] }[];
}
/** What a dialog for saving a file is asked for. */
export interface SaveOptions {
  defaultPath: string;
  filters: { name: string; extensions: string[] }[];
}

/** Whoever calls the Api: the window, or another program through the control socket. */
export interface Caller {
  /** Whether a path it names is used as it is. The window's isn't: there a file dialog is how the person picks one. */
  names: boolean;
  /** Resolves to whether to go ahead with something that can't be undone. */
  ask(text: string, detail: string, button: string): Promise<boolean>;
  /** The files or folders to work with. None, when the person cancelled. */
  pick(options: PickOptions): Promise<string[]>;
  /** Where to save a file. Nothing, when the person cancelled. */
  save(options: SaveOptions): Promise<string | undefined>;
}

/**
 * Everything the service needs from outside itself. The desktop app gives it Electron's. xlmc, when
 * it runs the launcher without a window, gives it what Node and the system have.
 */
export interface Outside {
  /** The launcher's data folder: settings, accounts, and the game folder unless another was chosen. */
  dir: string;
  /** The launcher's version. */
  version: string;
  /** The Azure client ID that Microsoft sign-in uses. Empty when the build has none. */
  clientId: string;
  vault: Vault;
  /** Whether sign-ins are also kept where a launcher without a keychain can read them. See Accounts. */
  keepOpen?: boolean;
  /** How the build names itself, and the lines About shows. Asked once, at the start. */
  describe(): Promise<{ label: string; about: [string, string][] }>;
  /** The face on a skin, as a picture to show next to the account. Nothing, when it can't be drawn. */
  drawFace(skinUrl: string): Promise<string | undefined>;
  emit<K extends keyof Events>(name: K, payload: Events[K]): void;
  settingsChanged(settings: Settings): void;
  /** A game started or ended. */
  activityChanged(): void;
  /** The person at the window, who is asked and picks files. Without a window there is nobody. */
  person?: Caller;
  /** Opens a file or folder with what the system uses for it. */
  open(path: string): Promise<void>;
  /** Shows a file in its folder. */
  reveal(path: string): Promise<void>;
  /** Opens a web page in the browser. */
  browse(url: string): Promise<void>;
  copy(text: string): Promise<void>;
  /** Puts the window away while a game runs, and brings it back. */
  hideWindow?(): void;
  showWindow?(): void;
}

const needsPath = async (): Promise<never> => {
  throw new Error('That needs a path.');
};
/** Nobody is there to ask, so a program says everything itself, and has agreed to what it calls. */
const PROGRAM: Caller = { names: true, ask: async () => true, pick: needsPath, save: needsPath };

/** The AI at work on a Studio project. */
interface Working {
  run: StudioRun;
  /** The project's name, to say what is going on. */
  name: string;
  abort: AbortController;
  /** Resolves once it has ended and is written down. */
  over: Promise<void>;
}

interface Running {
  session: Session;
  abort: AbortController;
  child?: ChildProcess;
  stopped?: boolean;
  /** When playtime was last written down. */
  counted?: number;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class Service {
  settings: Settings = { ...DEFAULTS };
  private build: Awaited<ReturnType<Outside['describe']>>;
  private readonly configFile: string;
  private readonly defaultDir: string;
  private readonly running = new Map<string, Running>();
  private readonly jobs = new Map<string, Job>();
  private readonly logs = new Map<string, LogLine[]>();
  private readonly pendingLog = new Map<string, LogLine[]>();
  /** Where modpacks were exported to. Only these can be shown, not any path the window asks for. */
  private readonly exported = new Set<string>();
  /** The Studio projects that are being built right now. */
  private readonly building = new Set<string>();
  /** The Studio projects the AI is working on right now, by their ids. */
  private readonly working = new Map<string, Working>();
  private readonly studioKeys: StudioKeyStore;
  private readonly accounts: Accounts;
  private readonly clock: NodeJS.Timeout;

  constructor(private readonly outside: Outside) {
    this.build = { label: outside.version, about: [['Version', outside.version]] };
    this.configFile = join(outside.dir, 'config.json');
    this.defaultDir = join(outside.dir, 'game');
    this.accounts = new Accounts(
      join(outside.dir, 'accounts.json'), outside.clientId, outside.vault, outside.drawFace, (list) => this.emit('accounts', list), outside.keepOpen,
    );
    this.studioKeys = new StudioKeyStore(join(outside.dir, 'studio-key.json'), outside.vault);
    store.onInstancesChanged(() => this.emit('instances', store.listInstances()));
    // Playtime is saved every minute, so it survives the launcher closing before the game does.
    this.clock = setInterval(() => void this.countPlaytime(), 60_000);
  }

  async start(): Promise<void> {
    // Read once at the start: a rebuild replaces the files, but not the code that is running.
    this.build = await this.outside.describe().catch(() => this.build);
    const config = await readJson<Config>(this.configFile);
    const memory = Math.round(os.totalmem() / 1024 ** 3);
    const { accent, ...saved } = config?.settings ?? {};
    // Black and white used to be what everyone started with, so an older file doesn't say it was picked.
    const picked = accent === 'mono' && !config?.worldAccent ? undefined : accent;
    this.settings = { ...DEFAULTS, ram: Math.max(2, Math.min(4, Math.floor(memory / 2))), ...fromAccent(picked), ...saved };
    await setRoot(config?.gameDir ?? this.defaultDir).catch(() => setRoot(this.defaultDir));
    await store.loadInstances();
    await this.accounts.load();
    this.outside.settingsChanged(this.settings);
  }

  async dispose(): Promise<void> {
    clearInterval(this.clock);
    // The AI stops with the launcher: nothing would carry out what it asks for next.
    for (const { abort } of this.working.values()) abort.abort(new Error('XLauncher is closing.'));
    await Promise.all([...this.working.values()].map((w) => w.over));
    await this.countPlaytime();
  }

  get playing(): Session[] {
    return [...this.running.values()].filter((r) => r.session.phase === 'running').map((r) => r.session);
  }

  /** What is going on that stopping the launcher would cut off, a line for each. Nothing, when it can stop. */
  activity(): string[] {
    const name = (id: string) => store.listInstances().find((i) => i.id === id)?.name ?? 'A game';
    return [
      ...[...this.running.values()].filter((r) => r.session.phase !== 'ended')
        .map((r) => `${name(r.session.instanceId)} is ${r.session.phase === 'running' ? 'running' : 'starting'}.`),
      ...[...this.jobs.values()].filter((j) => j.state === 'running' || j.state === 'paused').map((j) => `${j.title} is being installed.`),
      ...[...this.working.values()].map((w) => `The AI is working on ${w.name}.`),
    ];
  }

  private emit<K extends keyof Events>(name: K, payload: Events[K]): void {
    this.outside.emit(name, payload);
  }

  private saveConfig() {
    return writeJson(this.configFile, { settings: this.settings, gameDir: paths.root } satisfies Config);
  }

  private async countPlaytime(): Promise<void> {
    for (const [id, run] of this.running) {
      if (run.session.phase !== 'running' || !run.counted) continue;
      const now = Date.now();
      const seconds = Math.round((now - run.counted) / 1000);
      run.counted = now;
      await store.patchInstance(id, { playtime: store.getInstance(id).playtime + seconds, lastPlayed: now }).catch(() => {});
    }
  }

  private update(run: Running, patch: Partial<Session>) {
    const { phase } = run.session;
    run.session = { ...run.session, ...patch };
    this.emit('session', run.session);
    if (run.session.phase === phase) return;
    this.updateGate();
    this.outside.activityChanged();
  }

  /** Holds background downloads back while a game is running. */
  private updateGate() {
    gate.set(this.settings.pauseDownloads && this.playing.length > 0);
    const state = gate.closed ? 'paused' : 'running';
    for (const job of this.jobs.values()) {
      if ((job.state === 'running' || job.state === 'paused') && job.state !== state) this.setJob({ ...job, state });
    }
  }

  private setJob(job: Job) {
    this.jobs.set(job.id, job);
    this.emit('job', job);
  }

  private log(id: string, line: LogLine) {
    const lines = this.logs.get(id) ?? [];
    lines.push(line);
    if (lines.length > LOG_LIMIT) lines.splice(0, lines.length - LOG_LIMIT);
    this.logs.set(id, lines);
    // Sent in batches: a modded game can write thousands of lines while it loads.
    const pending = this.pendingLog.get(id);
    if (pending) return void pending.push(line);
    const batch = [line];
    this.pendingLog.set(id, batch);
    setTimeout(() => {
      this.pendingLog.delete(id);
      this.emit('log', { instanceId: id, lines: batch });
    }, 100);
  }

  private async run(id: string, quickPlay: { world?: string; server?: string }): Promise<void> {
    const instance = store.getInstance(id);
    if (['launching', 'running'].includes(this.running.get(id)?.session.phase ?? '')) return;
    if ([...this.jobs.values()].some((j) => j.instanceId === id && (j.state === 'running' || j.state === 'paused'))) {
      throw new Error(`${instance.name} is still being installed.`);
    }
    const run: Running = {
      abort: new AbortController(),
      session: { instanceId: id, phase: 'launching', title: 'Getting ready', pct: 0, step: '', steps: [] },
    };
    this.running.set(id, run);
    this.logs.set(id, []);
    this.update(run, {});
    const note = (text: string) =>
      this.log(id, { time: new Date().toTimeString().slice(0, 8), level: 'INFO', text });

    try {
      const { signal } = run.abort;
      const player = await this.accounts.player();
      const gameDir = store.gameDir(id);
      await mkdir(gameDir, { recursive: true });
      let step = '';
      const prepared = await prepare(instance, gameDir, {
        signal,
        verify: this.settings.checkFiles,
        onProgress: (p) => {
          if (p.title !== step) note((step = p.title));
          this.update(run, p);
        },
      });
      signal.throwIfAborted();
      await store.patchInstance(id, {
        loaderVersion: prepared.loaderVersion, javaMajor: prepared.javaMajor, lastPlayed: Date.now(),
      });
      const args = buildArguments({
        prepared, player, gameDir, quickPlay,
        ram: instance.ram,
        jvmArgs: instance.jvmArgs || this.settings.jvmArgs,
        gameArgs: instance.gameArgs || this.settings.gameArgs,
        window: instance.window === 'default' ? this.settings.window : instance.window,
        launcherVersion: this.outside.version,
      });
      if (prepared.javaStandIn) note(`Couldn't download Java ${prepared.javaMajor}, so this uses the one in ${prepared.java}`);
      if (prepared.colorsMixedUp) note("Couldn't download LegacyFix, so red and blue are mixed up this time");
      const ignored = java.meddlers();
      if (ignored.length) note(`Leaving out ${ignored.join(' and ')}, which this computer sets for every Java`);
      // Typed arguments can replace the memory and the name.
      const memory = args.includes(`-Xmx${instance.ram}G`) ? `${instance.ram} GB, ` : '';
      note(`Java ${prepared.javaMajor}, ${memory}${player.demo ? 'demo mode' : `playing as ${optionValue(args, '--username') ?? player.name}`}`);
      await this.play(run, prepared.java, args, gameDir, player.demo ? '' : player.token, player.demo);
    } catch (error) {
      if (run.abort.signal.aborted) return this.update(run, { phase: 'ended', exitCode: null });
      this.log(id, { time: new Date().toTimeString().slice(0, 8), level: 'ERROR', text: message(error) });
      this.update(run, { phase: 'ended', exitCode: null, error: message(error) });
    }
  }

  private play(run: Running, javaPath: string, args: string[], cwd: string, token: string, demo: boolean): Promise<void> {
    const id = run.session.instanceId;
    const hide = (text: string, name: string) => (token ? text.replaceAll(token, name) : text);
    this.update(run, {
      command: commandLines(javaPath, args.map((arg) => hide(arg, TOKEN)))
        .map((line) => nameParts(line, [[TOKEN], ['$instance_path', store.folder(id)], ['$xlmc_path', paths.root]])),
    });
    return new Promise((resolve, reject) => {
      const child = spawn(javaPath, args, {
        cwd,
        env: java.javaEnv(),
        // The game keeps running when the launcher quits.
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      run.child = child;
      child.once('error', (error: NodeJS.ErrnoException) => {
        const intel = process.platform === 'darwin' && process.arch === 'arm64' && (error.errno === -86 || /Unknown system error -86|EBADARCH/.test(error.message));
        reject(new Error(intel
          ? 'This Minecraft version only runs on Intel Java, which needs Rosetta. Run "softwareupdate --install-rosetta" in Terminal, then try again.'
          : `Couldn't start Java: ${error.message}`));
      });
      child.once('spawn', () => {
        const now = Date.now();
        run.counted = now;
        this.update(run, { phase: 'running', pct: 100, startedAt: now, demo });
        if (this.settings.hideWhilePlaying) this.outside.hideWindow?.();
        resolve();
      });
      for (const stream of [child.stdout!, child.stderr!]) {
        const reader = new LogReader((line) => this.log(id, { ...line, text: hide(line.text, '[token]') }));
        stream.setEncoding('utf8').on('data', (chunk: string) => reader.write(chunk)).on('end', () => reader.end());
      }
      child.once('close', (code) => void this.closed(run, code));
    });
  }

  private async closed(run: Running, code: number | null): Promise<void> {
    if (run.session.phase !== 'running') return;
    const id = run.session.instanceId;
    await this.countPlaytime();
    const { worlds } = await store.listWorlds(id).catch(() => ({ worlds: [] }));
    const latest = worlds[0];
    if (latest?.lastPlayed && latest.lastPlayed >= (run.session.startedAt ?? Infinity)) {
      await store.patchInstance(id, { lastWorld: latest.name }).catch(() => {});
    }
    const crashed = !run.stopped && code !== 0;
    this.log(id, {
      time: new Date().toTimeString().slice(0, 8),
      level: crashed ? 'ERROR' : 'INFO',
      text: run.stopped ? 'Game stopped from the launcher' : `Game closed, exit code ${code ?? 'unknown'}`,
    });
    this.update(run, {
      phase: 'ended',
      exitCode: run.stopped ? 0 : code,
      error: crashed ? `Minecraft closed with exit code ${code ?? 'unknown'}.` : undefined,
    });
    if (this.settings.hideWhilePlaying && !this.playing.length) this.outside.showWindow?.();
  }

  private busy(id: string) {
    if (['launching', 'running'].includes(this.running.get(id)?.session.phase ?? '')) throw new Error('Close the game first.');
  }

  private async importFrom(path: string, project?: Project, versionId?: string): Promise<Instance> {
    const job: Job = { id: randomUUID(), title: project?.title ?? 'Modpack', projectId: project?.id, pct: 0, state: gate.closed ? 'paused' : 'running' };
    return this.track(job, (update) =>
      importPack(path, {
        ram: Math.max(this.settings.ram, 4),
        title: project?.title,
        scene: project?.scene,
        pack: project && versionId ? { projectId: project.id, versionId, title: project.title } : undefined,
        onCreated: (instance) => update({ instanceId: instance.id, title: instance.name }),
        onProgress: (pct) => update({ pct }),
      }),
    );
  }

  /** Runs a background install and reports how it goes. */
  private async track<T>(job: Job, work: (update: (patch: Partial<Job>) => void) => Promise<T>): Promise<T> {
    let current = job;
    const update = (patch: Partial<Job>) => {
      const next = { ...(this.jobs.get(job.id) ?? current), ...patch };
      if (JSON.stringify(next) === JSON.stringify(current)) return;
      this.setJob((current = next));
    };
    this.setJob(job);
    try {
      const result = await work(update);
      update({ pct: 100, state: 'done' });
      return result;
    } catch (error) {
      update({ state: 'failed', error: message(error) });
      throw error;
    }
  }

  private async installPack(project: Project): Promise<void> {
    const versions = await modrinth.projectVersions(project.id, undefined, undefined);
    const known = LOADERS.filter((l) => l !== 'vanilla');
    const pick = versions.find((v) => v.loaders.some((l) => known.includes(l as (typeof known)[number])));
    if (!pick) throw new Error(`${project.title} needs a mod loader XLauncher doesn't support yet.`);
    const file = modrinth.primaryFile(pick);
    const path = join(paths.cache, `${pick.id}.mrpack`);
    await ensureFiles([{ urls: [file.url], path, sha512: file.hashes.sha512, size: file.size }]);
    try {
      await this.importFrom(path, project, pick.id);
    } finally {
      await rm(path, { force: true });
    }
  }

  private async studioChanged(): Promise<void> {
    this.emit('studio', await studio.listProjects());
  }

  private studioInstance(project: StudioProject): Instance {
    const instance = store.listInstances().find((i) => i.id === project.instanceId);
    if (!instance) throw new Error(`The instance that ${project.name} was made for is gone.`);
    return instance;
  }

  /** The instance's mods other than the project's own, by their file names. */
  private async studioMods(project: StudioProject): Promise<{ dir: string; names: string[] }> {
    const dir = join(store.gameDir(project.instanceId), content.FOLDERS.mod);
    const own = studio.fileName(project);
    return { dir, names: (await readdir(dir).catch(() => [])).filter((name) => name.endsWith('.jar') && name !== own).sort() };
  }

  /** What a Studio project is built against: its instance as a launch would get it ready, and that instance's other mods. */
  private async studioGround(project: StudioProject, signal?: AbortSignal, onProgress?: (pct: number) => void) {
    const instance = this.studioInstance(project);
    const gameDir = store.gameDir(instance.id);
    await mkdir(gameDir, { recursive: true });
    // The same step a launch starts with. It gets what is missing, and says what the game is made of.
    const prepared = await prepare(instance, gameDir, {
      signal: signal ?? new AbortController().signal,
      verify: false,
      onProgress: (p) => onProgress?.(p.pct),
    });
    await store.patchInstance(instance.id, { loaderVersion: prepared.loaderVersion, javaMajor: prepared.javaMajor });
    const { dir, names } = await this.studioMods(project);
    return { prepared, modsDir: dir, mods: names.map((name) => join(dir, name)) };
  }

  /** Builds a Studio project against its instance, and puts the result into that instance's mods. */
  private async buildStudio(id: string, signal?: AbortSignal): Promise<StudioBuild> {
    const project = await studio.getProject(id);
    const instance = this.studioInstance(project);
    // The game holds on to the mod's file while it runs.
    this.busy(instance.id);
    if (this.building.has(project.id)) throw new Error(`${project.name} is being built already.`);
    this.building.add(project.id);
    const started = Date.now();
    const job: Job = { id: randomUUID(), title: `Building ${project.name}`, studioId: project.id, pct: 0, state: 'running' };
    try {
      return await this.track(job, async (update) => {
        const { prepared, modsDir, mods } = await this.studioGround(project, signal, (pct) => update({ pct: Math.floor(pct * 0.8) }));
        const others = (await java.listRuntimes().catch(() => [])).filter((r) => r.path !== prepared.java);
        const built = await studioBuild.build({
          project, dir: project.folder, java: prepared.java, javaMajor: prepared.javaMajor, classpath: prepared.classpath, mods, others, signal,
        });
        const file = built.jar && (await studio.install(built.jar, modsDir, project));
        await studio.markBuilt(project.id, !!file);
        void this.studioChanged();
        // What the compiler can't see: files that are missing or point at nothing. It never keeps a mod from building.
        const remarks = await studioBuild.libraries(prepared.classpath, mods)
          .then((jars) => checkFiles({ dir: project.folder, modId: project.modId, reference: openReference(jars) }))
          .catch(() => []);
        return { ok: !!file, problems: [...built.problems, ...remarks], file, seconds: Math.round((Date.now() - started) / 100) / 10 };
      });
    } finally {
      this.building.delete(project.id);
    }
  }

  /** Everything a Studio project is built against, for the AI to look things up in. */
  private async studioReference(project: StudioProject, signal: AbortSignal): Promise<{ reference: Reference; java: string }> {
    const { prepared, mods } = await this.studioGround(project, signal);
    return { reference: openReference(await studioBuild.libraries(prepared.classpath, mods)), java: prepared.java };
  }

  /** While the AI works on a project, building, trying and deleting it are the AI's to do. */
  private leftToTheAi(project: StudioProject) {
    if (this.working.has(project.id)) throw new Error(`The AI is working on ${project.name} right now. Wait for it, or stop it first.`);
  }

  /** Puts the AI to work on a request. Resolves once it has started: how it goes arrives as events. */
  private async startStudioRun(id: string, prompt: string, options: StudioRunOptions = {}): Promise<StudioRun> {
    const project = await studio.getProject(id);
    const asked = typeof prompt === 'string' ? prompt.trim() : '';
    if (!asked) throw new Error('Say what to make.');
    if (asked.length > STUDIO_PROMPT_LIMIT) throw new Error(`That is too much to ask for at once. Keep it under ${STUDIO_PROMPT_LIMIT} characters.`);
    this.leftToTheAi(project);
    const instance = this.studioInstance(project);
    // It builds and tries the mod, and both need the game closed.
    this.busy(instance.id);
    const model = options?.model ?? this.settings.studioModel;
    if (!settingFits('studioModel', model, STUDIO_MODEL)) throw new Error(`${String(model)} isn't the name of a model.`);
    const effort = options?.effort;
    if (effort !== undefined && !STUDIO_EFFORTS.includes(effort)) throw new Error(`The effort is one of ${STUDIO_EFFORTS.join(', ')}.`);
    const key = await this.studioKeys.get();
    const earlier = await studio.pastRuns(project.id);
    const mods = (await this.studioMods(project)).names;
    // Asked again, because another request may have started while the files were read.
    this.leftToTheAi(project);

    const run: StudioRun = {
      id: randomUUID(), projectId: project.id, prompt: asked, model, state: 'running', started: Date.now(), steps: [], answer: '',
      usage: { turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    };
    const abort = new AbortController();
    let reference: Promise<{ reference: Reference; java: string }> | undefined;
    // Read once for the whole run. A try that failed is made again the next time it is asked for.
    const looked = (signal: AbortSignal) => (reference ??= this.studioReference(project, signal).catch((error) => {
      reference = undefined;
      throw error;
    }));
    const bench: Workbench = {
      project,
      build: (signal) => this.buildStudio(project.id, signal),
      test: (signal) => this.testStudio(project.id, {}, signal),
      worldTest: (signal) => this.testStudioWorld(project.id, {}, signal),
      reference: async (signal) => (await looked(signal)).reference,
      // On the Java the game runs on, which the instance has for certain.
      code: async (path, signal) => {
        const { reference, java } = await looked(signal);
        return codeOf(reference, path, java, signal);
      },
    };
    const facts = [
      `Name: ${project.name}`,
      `Mod id: ${project.modId}`,
      `The Java package for its code: ${studio.packageOf(project)}`,
      `It is made for the instance ${instance.name}: Minecraft ${instance.mc}, ${LOADER_NAMES[instance.loader]}${instance.loaderVersion ? ` ${instance.loaderVersion}` : ''}${instance.javaMajor ? `, Java ${instance.javaMajor}` : ''}`,
      mods.length ? `The instance's other mods: ${mods.join(', ')}` : "The instance has no other mods, so Fabric API isn't there either.",
    ];
    // The last word on a run goes out once it is written down and the project is free again, so that whoever hears it can ask for more.
    let last: StudioRunEvent | undefined;
    const over = work({
      run, bench, facts, earlier,
      model: openModel({ key, model, effort }),
      guide: studio.guide(project),
      signal: abort.signal,
      emit: (event) => {
        if (event.type === 'run' && event.run.state !== 'running') last = event;
        else this.emit('studioRun', event);
      },
    })
      .then(() => studio.keepRun(run))
      .catch(() => {})
      .finally(() => {
        this.working.delete(project.id);
        this.outside.activityChanged();
        if (last) this.emit('studioRun', last);
      });
    this.working.set(project.id, { run, name: project.name, abort, over });
    this.outside.activityChanged();
    return run;
  }

  /**
   * Tests a Studio project in a world: builds the mod and its tests, and has a server without a window run them.
   * The server runs in a folder of the project, so nothing of the instance is touched but its mods, which are read.
   */
  private async testStudioWorld(id: string, options: { timeout?: number } = {}, signal?: AbortSignal): Promise<StudioWorldTest> {
    const project = await studio.getProject(id);
    // Mojang's server only runs for someone who agrees to its EULA, and that is the player's to do.
    if (this.settings.studioEula !== true) {
      throw new Error("Testing a mod in a world starts a Minecraft server, which needs your agreement to Minecraft's EULA (https://aka.ms/MinecraftEULA). Agree under Studio's AI in the settings, or with: xlmc settings set studioEula true");
    }
    const build = await this.buildStudio(id, signal);
    const none = { tests: [], problems: [], log: [] };
    if (!build.ok) return { build, ...none };
    if (this.building.has(project.id)) throw new Error(`${project.name} is being built already.`);
    this.building.add(project.id);
    const job: Job = { id: randomUUID(), title: `Testing ${project.name} in a world`, studioId: project.id, pct: 0, state: 'running' };
    try {
      return await this.track(job, async (update) => {
        const { prepared, modsDir, mods } = await this.studioGround(project, signal);
        const reference = openReference(await studioBuild.libraries(prepared.classpath, mods));
        if (!(await reference.has(GAME_TEST))) {
          throw new Error("Tests in a world are run by Fabric API, which isn't among the instance's mods. Add Fabric API to the instance first.");
        }
        const others = (await java.listRuntimes().catch(() => [])).filter((r) => r.path !== prepared.java);
        const modJar = join(modsDir, studio.fileName(project));
        const tests = await studioBuild.buildTests({
          project, dir: project.folder, java: prepared.java, javaMajor: prepared.javaMajor, classpath: prepared.classpath, mods, others, modJar, signal,
          extra: sweepSource(project.modId),
        });
        if (!tests.jar) return { build, ...none, problems: tests.problems };
        update({ pct: 20 });
        const server = await prepareServer(this.studioInstance(project).mc, prepared.loaderVersion ?? '', signal);
        update({ pct: 40 });
        const timeout = Number.isFinite(options?.timeout) ? Math.min(1800, Math.max(1, Math.round(options.timeout!))) : WORLD_WAIT;
        const ran = await runWorldTests({ dir: join(project.folder, 'build', 'server'), java: prepared.java, server, mods: [...mods, modJar, tests.jar], timeout, signal });
        const remarks = ran.registered ? await checkRegistered({ dir: project.folder, modId: project.modId, reference }, ran.registered).catch(() => []) : [];
        const bad = ran.outcome === 'crashed' || ran.outcome === 'timeout' || ran.outcome === 'none';
        // When the tests ran, what the server warned of that names the mod or its tests: a recipe it couldn't read, a test that failed.
        const log = bad ? excerpt(ran.lines, 'crashed', project.modId) : ran.lines.filter((line) => line.level !== 'INFO' && line.level !== 'DEBUG' && line.text.includes(project.modId)).slice(0, 60);
        return { build, outcome: ran.outcome, tests: ran.tests, problems: remarks, registered: ran.registered, log };
      });
    } finally {
      this.building.delete(project.id);
    }
  }

  /** Waits for a game that was just started to say how a mod did in it. */
  private async watchStudio(instanceId: string, modId: string, seconds: number, signal?: AbortSignal): Promise<StudioOutcome> {
    const end = Date.now() + seconds * 1000;
    for (;;) {
      signal?.throwIfAborted();
      const run = this.running.get(instanceId);
      const verdict = judge(this.logs.get(instanceId) ?? [], modId);
      if (verdict) return verdict;
      if (!run || run.session.phase === 'ended') {
        // A launch that never got as far as the game says nothing about the mod. One that was cancelled just ends.
        if (run?.session.error && !run.session.startedAt) throw new Error(run.session.error);
        return run?.session.exitCode ? 'crashed' : 'closed';
      }
      if (Date.now() > end) return 'timeout';
      await pause(200);
    }
  }

  private async testStudio(id: string, options: { keep?: boolean; timeout?: number } = {}, signal?: AbortSignal): Promise<StudioTest> {
    const build = await this.buildStudio(id, signal);
    if (!build.ok) return { build, log: [] };
    const { instanceId, modId } = await studio.getProject(id);
    const wait = Number.isFinite(options?.timeout) ? Math.min(900, Math.max(1, Math.round(options.timeout!))) : TEST_WAIT;
    const over = () => this.running.get(instanceId)?.session.phase === 'ended';
    signal?.throwIfAborted();
    // Whoever stops the try stops the game it started, too.
    const stopGame = () => void this.program.stop(instanceId);
    signal?.addEventListener('abort', stopGame, { once: true });
    let outcome: StudioOutcome;
    try {
      await this.run(instanceId, {});
      outcome = await this.watchStudio(instanceId, modId, wait, signal);
    } catch (error) {
      if (signal?.aborted) {
        await this.program.stop(instanceId);
        for (let waited = 0; waited < 15_000 && !over(); waited += 100) await pause(100);
      }
      throw error;
    } finally {
      signal?.removeEventListener('abort', stopGame);
    }
    // What a crash has to say comes after its first line, so the game gets a moment to finish saying it.
    for (let waited = 0; outcome === 'crashed' && waited < 2000 && !over(); waited += 50) await pause(50);
    // Read before the game is closed, so that closing it isn't taken for what went wrong.
    const log = excerpt(this.logs.get(instanceId) ?? [], outcome, modId);
    if (options?.keep !== true) {
      await this.program.stop(instanceId);
      for (let waited = 0; waited < 15_000 && !over(); waited += 100) await pause(100);
    }
    return { build, outcome, log };
  }

  /** A path the caller named, when it is one to take as it is. */
  private named(caller: Caller, path: unknown): string | undefined {
    if (!caller.names || path === undefined || path === null) return undefined;
    // Seen from here, a relative path would start in the launcher's folder, not in the program's.
    if (typeof path !== 'string' || !isAbsolute(path)) throw new Error(`${String(path)} isn't a full path.`);
    return path;
  }

  /** The Api as one caller gets it. Only who is asked, and whose paths are taken, differs between them. */
  private readonly surface = (caller: Caller): Api => ({
    snapshot: async () => ({
      instances: store.listInstances(),
      settings: this.settings,
      accounts: this.accounts.list(),
      sessions: [...this.running.values()].map((r) => r.session),
      jobs: [...this.jobs.values()].filter((j) => j.state === 'running' || j.state === 'paused'),
      signInReady: this.accounts.ready,
      gameDir: paths.root,
      gameDirLabel: this.label(paths.root),
      platform: process.platform,
      arch: process.arch,
      totalMemory: Math.round(os.totalmem() / 1024 ** 3),
      version: this.build.label,
      about: this.build.about,
    }),

    setSettings: async (patch) => {
      const known = Object.fromEntries(Object.entries(patch).filter(([k, v]) => Object.hasOwn(DEFAULTS, k) && settingFits(k, v, DEFAULTS[k as keyof Settings])));
      this.settings = { ...this.settings, ...known };
      await this.saveConfig();
      this.outside.settingsChanged(this.settings);
      this.updateGate();
      this.emit('settings', this.settings);
    },

    chooseGameDir: async (path) => {
      if ([...this.running.values()].some((r) => r.session.phase !== 'ended')) throw new Error('Close the game first.');
      const dir = this.named(caller, path) ?? (await caller.pick({ title: 'Choose the game folder', properties: ['openDirectory', 'createDirectory'] }))[0];
      if (!dir) return;
      // A folder with other things in it gets its own subfolder, so nothing gets mixed up.
      const ours = await exists(join(dir, 'instances'));
      const empty = !(await folderSize(dir).catch(() => 0));
      await setRoot(ours || empty ? dir : join(dir, 'XLauncher'));
      await store.loadInstances();
      await this.saveConfig();
      this.emit('gameDir', { path: paths.root, label: this.label(paths.root) });
    },

    openGameDir: () => this.outside.open(paths.root),

    versions: versionList,
    versionInfo: async (mc): Promise<VersionInfo> => {
      const version = await versionJson(mc);
      let loadersUnknown = false;
      const loaders = Object.fromEntries(
        await Promise.all(
          LOADERS.map(async (l) => [l, await loaderSupports(l, mc).catch(() => ((loadersUnknown = true), false))] as const),
        ),
      ) as VersionInfo['loaders'];
      return {
        javaMajor: java.javaNeeds(version).majorVersion,
        javaInstalled: await java.isRuntimeInstalled(version).catch(() => false),
        loaders,
        loadersUnknown,
      };
    },

    createInstance: async (input) => {
      const instance = await store.createInstance(input);
      void versionJson(instance.mc)
        .then((v) => store.patchInstance(instance.id, { javaMajor: java.javaNeeds(v).majorVersion }))
        .catch(() => {});
      return instance;
    },
    updateInstance: async (id, patch) => void (await store.patchInstance(id, store.cleanPatch(patch))),
    markOpened: async (id) => void (await store.patchInstance(id, { lastOpened: Date.now() })),
    duplicateInstance: async (id, worlds) => {
      this.busy(id);
      return store.duplicateInstance(id, worlds === true);
    },
    deleteInstance: async (id) => {
      this.busy(id);
      const { name } = store.getInstance(id);
      const sure = await caller.ask(`Delete ${name}?`, 'This removes its mods, worlds, backups and screenshots for good.', 'Delete');
      if (sure) await store.deleteInstance(id);
      return sure;
    },
    instanceSize: (id) => folderSize(store.gameDir(store.getInstance(id).id)),
    instanceHash: (id) => instanceHash(store.getInstance(id)),
    openFolder: async (id, sub = 'root') => {
      const names = { root: '', mods: 'mods', saves: 'saves', screenshots: 'screenshots', logs: 'logs' };
      if (!(sub in names)) return;
      const dir = join(store.gameDir(store.getInstance(id).id), names[sub]);
      await mkdir(dir, { recursive: true });
      await this.outside.open(dir);
    },
    instancePaths: (id) => instancePaths(store.getInstance(id)),
    showInstancePath: async (id, pathId) => {
      const found = (await instancePaths(store.getInstance(id))).find((p) => p.id === pathId);
      if (!found?.exists) throw new Error("That isn't there any more.");
      await (found.kind === 'file' ? this.outside.reveal(found.path) : this.outside.open(found.path));
    },
    libraries: (id) => instanceLibraries(store.getInstance(id)),
    showLibrary: async (id, libraryId) => {
      const found = (await instanceLibraries(store.getInstance(id))).libraries.find((l) => l.id === libraryId);
      if (!found?.exists) throw new Error("That isn't there any more.");
      await this.outside.reveal(found.path);
    },

    importPack: async (path) => {
      // The window's own path is of a file that was dropped on it, or opened with the launcher.
      const picked = this.named(caller, path) ?? (path || (await caller.pick({
        title: 'Import a modpack', properties: ['openFile'], filters: [{ name: 'Modpack', extensions: ['mrpack', 'zip'] }],
      }))[0]);
      return picked ? this.importFrom(picked) : null;
    },
    exportPack: async (id, path) => {
      const instance = store.getInstance(id);
      const filePath = this.named(caller, path) ?? await caller.save({
        defaultPath: `${instance.name.replace(/[/\\:*?"<>|]/g, '')}.mrpack`,
        filters: [{ name: 'Modrinth modpack', extensions: ['mrpack'] }],
      });
      if (!filePath) return null;
      await exportPack(instance, filePath);
      this.exported.add(filePath);
      return filePath;
    },
    showExport: async (path) => {
      if (!this.exported.has(path) || !(await exists(path))) throw new Error("That file isn't there any more.");
      await this.outside.reveal(path);
    },

    launch: (id, target) => this.run(id, { world: target?.world && plainName(target.world), server: target?.server }),
    stop: async (id) => {
      const run = this.running.get(id);
      if (!run) return;
      if (run.session.phase === 'launching') run.abort.abort(new Error('Cancelled'));
      else if (run.session.phase === 'running' && run.child) {
        const { child } = run;
        run.stopped = true;
        child.kill();
        setTimeout(() => child.exitCode === null && child.signalCode === null && child.kill('SIGKILL'), 10_000).unref();
      }
    },
    log: async (id) => {
      const live = this.logs.get(store.getInstance(id).id);
      if (live?.length) return live;
      const file = join(store.gameDir(id), 'logs', 'latest.log');
      const info = await stat(file).catch(() => undefined);
      if (!info || info.size > 32 * 1024 ** 2) return [];
      const lines: LogLine[] = [];
      for (const line of (await readFile(file, 'utf8')).split(/\r?\n/)) if (line.trim()) lines.push(parsePlain(line, lines.at(-1)));
      return lines.slice(-LOG_LIMIT);
    },

    worlds: async (id) => {
      const instance = store.getInstance(id);
      const [list, quickPlay] = await Promise.all([store.listWorlds(id), canQuickPlay(instance.mc)]);
      return { ...list, quickPlay };
    },
    backupWorld: (id, world) => store.backupWorld(store.getInstance(id).id, world),
    worldDetails: (id, world) => worldDetails(store.getInstance(id).id, world),
    worldSize: (id, world) => worldSize(store.getInstance(id).id, world),
    worldChunks: (id, world) => worldChunks(store.getInstance(id).id, world),
    showWorld: (id, world) => this.outside.open(worldFolder(store.getInstance(id).id, world)),
    playerNames: (id, world, ids) => playerNames(store.getInstance(id).id, world, ids),
    screenshots: (id) => store.listScreenshots(store.getInstance(id).id),
    openScreenshot: (id, file) => this.outside.open(join(store.gameDir(store.getInstance(id).id), 'screenshots', plainName(file))),

    content: (id, kind) => content.listContent(store.getInstance(id).id, this.kind(kind)),
    checkUpdates: (id, kind) => content.checkUpdates(store.getInstance(id), this.kind(kind)),
    toggleContent: async (id, kind, file, on) => {
      this.busy(id);
      await content.toggleContent(id, this.kind(kind), file, on);
    },
    updateContent: async (id, kind, files) => {
      this.busy(id);
      await content.updateContent(store.getInstance(id), this.kind(kind), files);
    },
    removeContent: async (id, kind, file) => {
      this.busy(id);
      const sure = await caller.ask(`Remove ${file}?`, `It is deleted from ${store.getInstance(id).name}.`, 'Remove');
      if (sure) await content.removeContent(id, this.kind(kind), file);
      return sure;
    },
    addLocalContent: async (id, kind, paths) => {
      const folder = join(store.gameDir(store.getInstance(id).id), content.FOLDERS[this.kind(kind)]);
      const extension = kind === 'mod' ? 'jar' : 'zip';
      const given = (Array.isArray(paths) ? paths : []).flatMap((path) => this.named(caller, path) ?? []);
      // The file dialog only offers these. A file of another kind would be copied and then never show up.
      const wrong = given.find((path) => !path.toLowerCase().endsWith(`.${extension}`));
      if (wrong) throw new Error(`${wrong} isn't a .${extension} file.`);
      const picked = given.length
        ? given
        : await caller.pick({ title: 'Add files', properties: ['openFile', 'multiSelections'], filters: [{ name: extension, extensions: [extension] }] });
      return content.copyIn(picked, folder);
    },

    search: modrinth.search,
    project: modrinth.project,
    installProject: async (project, instanceId) => {
      if (project.type === 'modpack') return this.installPack(project);
      if (!instanceId) throw new Error('Pick an instance to install to.');
      this.busy(instanceId);
      const instance = store.getInstance(instanceId);
      const kind: ContentKind = project.type;
      const job: Job = { id: randomUUID(), title: project.title, projectId: project.id, pct: 0, state: gate.closed ? 'paused' : 'running' };
      await this.track(job, (update) => content.installProject(instance, kind, project.id, { onProgress: (pct) => update({ pct }) }));
    },
    installedProjects: (id) => content.installedProjects(store.getInstance(id).id),

    studioProjects: () => studio.listProjects(),
    createStudioProject: async (input) => {
      const instance = store.getInstance(input?.instanceId);
      const project = await studio.createProject(input, instance);
      void this.studioChanged();
      return project;
    },
    deleteStudioProject: async (id) => {
      const project = await studio.getProject(id);
      if (this.building.has(project.id)) throw new Error(`${project.name} is being built right now.`);
      this.leftToTheAi(project);
      const sure = await caller.ask(`Delete ${project.name}?`, 'This removes its files for good. What it put into the instance stays there.', 'Delete');
      if (sure) {
        await studio.deleteProject(project.id);
        void this.studioChanged();
      }
      return sure;
    },
    openStudioProject: async (id) => this.outside.open((await studio.getProject(id)).folder),
    buildStudioProject: async (id) => {
      this.leftToTheAi(await studio.getProject(id));
      return this.buildStudio(id);
    },
    testStudioProject: async (id, options) => {
      this.leftToTheAi(await studio.getProject(id));
      return this.testStudio(id, options);
    },
    testStudioWorld: async (id, options) => {
      this.leftToTheAi(await studio.getProject(id));
      return this.testStudioWorld(id, options);
    },

    studioKey: () => this.studioKeys.info(),
    setStudioKey: (key) => this.studioKeys.set(key),
    clearStudioKey: () => this.studioKeys.clear(),
    checkStudioKey: async () => checkKey({ key: await this.studioKeys.get(), model: this.settings.studioModel }),
    startStudioRun: (id, prompt, options) => this.startStudioRun(id, prompt, options),
    stopStudioRun: async (id) => {
      const working = this.working.get((await studio.getProject(id)).id);
      if (!working) return;
      working.abort.abort(new Error('Stopped'));
      await working.over;
    },
    studioRun: async (id) => {
      const project = await studio.getProject(id);
      return this.working.get(project.id)?.run ?? (await studio.pastRuns(project.id)).at(-1) ?? null;
    },

    studioVisual: async (id) => visual.read(await studio.getProject(id)),
    studioTexture: async (id, path) => visual.pixels(await studio.getProject(id), path),
    changeStudioVisual: async (id, change) => {
      const project = await studio.getProject(id);
      this.leftToTheAi(project);
      // A build packs the files as they are at that moment, so they hold still for it.
      if (this.building.has(project.id)) throw new Error(`${project.name} is being built right now. Change it once that is done.`);
      const going = visual.removes(change);
      const done = !going || (await caller.ask(`Remove ${going}?`, `This deletes its files from ${project.name} for good.`, 'Remove'));
      const made = done ? await visual.change(project, change) : undefined;
      return { visual: await visual.read(project), made, done };
    },
    studioGameItems: async (id) => {
      const project = await studio.getProject(id);
      const instance = store.listInstances().find((i) => i.id === project.instanceId);
      // Only what is on the computer already: a look at a recipe is no reason to download the game, and a build that is going on has the files.
      if (!instance?.javaMajor || this.building.has(project.id) || this.running.has(instance.id)) return [];
      const reference = await this.studioReference(project, new AbortController().signal).catch(() => undefined);
      const items = (await reference?.reference.names().catch(() => undefined)) ?? [];
      return [...new Set(items.flatMap((name) => {
        const [, namespace, path] = /^assets\/([a-z0-9_.-]+)\/items\/([a-z0-9_.\/-]+)\.json$/.exec(name) ?? [];
        return namespace ? [`${namespace}:${path}`] : [];
      }))].sort();
    },

    runtimes: java.listRuntimes,
    findRuntimes: java.findRuntimes,
    runtimeDetails: java.runtimeDetails,
    showRuntime: async (id) => {
      const { path } = await java.getRuntime(id);
      if (!(await exists(path))) throw new Error('That Java runtime is gone.');
      await this.outside.reveal(path);
    },
    addRuntime: async (path) => {
      const picked = this.named(caller, path) ?? (await caller.pick({ title: 'Choose a Java folder', properties: ['openDirectory', 'openFile', 'treatPackageAsDirectory'] }))[0];
      return picked ? java.addCustomRuntime(picked) : null;
    },
    removeRuntime: java.removeRuntime,

    startSignIn: () =>
      this.accounts.start((result) =>
        this.emit('signIn', 'name' in result ? { state: 'done', name: result.name } : { state: 'failed', message: result.error }),
      ),
    cancelSignIn: async () => this.accounts.cancel(),
    switchAccount: (id) => this.accounts.use(id),
    signOut: (id) => this.accounts.signOut(id),

    copyText: (text) => this.outside.copy(String(text)),
    openExternal: async (url) => {
      const { protocol, hostname } = new URL(url);
      if (protocol !== 'https:' || !EXTERNAL.some((h) => hostname === h || hostname.endsWith(`.${h}`))) throw new Error('That link is not allowed.');
      await this.outside.browse(url);
    },
  });

  /** For other programs. */
  readonly program: Api = this.surface(PROGRAM);

  private forPerson?: Api;
  /** For the window, which asks the person. Without a window it is what a program gets. */
  get api(): Api {
    return (this.forPerson ??= this.outside.person ? this.surface(this.outside.person) : this.program);
  }

  private kind(kind: ContentKind): ContentKind {
    if (!(kind in content.FOLDERS)) throw new Error(`Unknown kind of content: ${kind}`);
    return kind;
  }

  private label(dir: string): string {
    const home = os.homedir();
    return process.platform !== 'win32' && dir.startsWith(`${home}/`) ? `~${dir.slice(home.length)}` : dir;
  }
}
