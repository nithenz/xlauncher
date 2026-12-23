import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import { isAbsolute, join } from 'node:path';
import { app, clipboard, dialog, shell, type BrowserWindow } from 'electron';
import type {
  Api, ContentKind, Events, Instance, Job, LogLine, Project, Session, Settings, VersionInfo,
} from '@shared/types';
import { settingFits } from '@shared/settings';
import { LOADERS } from '@shared/types';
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
import { playerNames, worldChunks, worldDetails, worldFolder, worldSize } from './core/worlds';
import { drawFace } from './face';
import { BUILD_FILE, fingerprint } from './fingerprint';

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
};

const SYSTEMS: Partial<Record<NodeJS.Platform, string>> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

const LOG_LIMIT = 5000;
const EXTERNAL = ['microsoft.com', 'modrinth.com', 'minecraft.net', 'aka.ms', 'live.com'];

/** Whoever calls the Api: the window, or another program through the control socket. */
interface Caller {
  /** Whether a path it names is used as it is. The window's isn't: there a file dialog is how the person picks one. */
  names: boolean;
  /** Resolves to whether to go ahead with something that can't be undone. */
  ask(text: string, detail: string, button: string): Promise<boolean>;
  /** The files or folders to work with. None, when the person cancelled. */
  pick(options: Electron.OpenDialogOptions): Promise<string[]>;
  /** Where to save a file. Nothing, when the person cancelled. */
  save(options: Electron.SaveDialogOptions): Promise<string | undefined>;
}

const needsPath = async (): Promise<never> => {
  throw new Error('That needs a path.');
};
/** Nobody is there to ask, so a program says everything itself, and has agreed to what it calls. */
const PROGRAM: Caller = { names: true, ask: async () => true, pick: needsPath, save: needsPath };

interface Running {
  session: Session;
  abort: AbortController;
  child?: ChildProcess;
  stopped?: boolean;
  /** When playtime was last written down. */
  counted?: number;
}

/** What identifies this build. A development build also names its native code, committed or not. */
async function readBuild(): Promise<{ label: string; facts: [string, string][] }> {
  const out = join(import.meta.dirname, '..');
  const info = await readJson<{ label: string; commit?: string }>(join(out, BUILD_FILE));
  const facts: [string, string][] = info?.commit ? [['Commit', info.commit]] : [];
  if (!app.isPackaged) {
    const native = await fingerprint(out);
    const built = new Date(native.built).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    facts.push(['Native build', `${native.id}, ${built}`]);
  }
  return { label: info?.label ?? app.getVersion(), facts };
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class Service {
  settings: Settings = { ...DEFAULTS };
  private build: Awaited<ReturnType<typeof readBuild>> = { label: app.getVersion(), facts: [] };
  private readonly configFile = join(app.getPath('userData'), 'config.json');
  private readonly defaultDir = join(app.getPath('userData'), 'game');
  private readonly running = new Map<string, Running>();
  private readonly jobs = new Map<string, Job>();
  private readonly logs = new Map<string, LogLine[]>();
  private readonly pendingLog = new Map<string, LogLine[]>();
  /** Where modpacks were exported to. Only these can be shown, not any path the window asks for. */
  private readonly exported = new Set<string>();
  private readonly accounts: Accounts;
  private readonly clock: NodeJS.Timeout;

  constructor(
    private readonly emit: <K extends keyof Events>(name: K, payload: Events[K]) => void,
    private readonly window: () => BrowserWindow | undefined,
    private readonly settingsChanged: (settings: Settings) => void,
    private readonly activityChanged: () => void,
    clientId: string,
    vault: Vault,
  ) {
    this.accounts = new Accounts(join(app.getPath('userData'), 'accounts.json'), clientId, vault, drawFace, (list) => this.emit('accounts', list));
    store.onInstancesChanged(() => this.emit('instances', store.listInstances()));
    // Playtime is saved every minute, so it survives the launcher closing before the game does.
    this.clock = setInterval(() => void this.countPlaytime(), 60_000);
  }

  async start(): Promise<void> {
    // Read once at the start: a rebuild replaces the files, but not the code that is running.
    this.build = await readBuild().catch(() => this.build);
    const config = await readJson<Config>(this.configFile);
    const memory = Math.round(os.totalmem() / 1024 ** 3);
    const { accent, ...saved } = config?.settings ?? {};
    // Black and white used to be what everyone started with, so an older file doesn't say it was picked.
    const picked = accent === 'mono' && !config?.worldAccent ? undefined : accent;
    this.settings = { ...DEFAULTS, ram: Math.max(2, Math.min(4, Math.floor(memory / 2))), ...fromAccent(picked), ...saved };
    await setRoot(config?.gameDir ?? this.defaultDir).catch(() => setRoot(this.defaultDir));
    await store.loadInstances();
    await this.accounts.load();
    this.settingsChanged(this.settings);
  }

  async dispose(): Promise<void> {
    clearInterval(this.clock);
    await this.countPlaytime();
  }

  get playing(): Session[] {
    return [...this.running.values()].filter((r) => r.session.phase === 'running').map((r) => r.session);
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
    this.activityChanged();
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
        launcherVersion: app.getVersion(),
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
        if (this.settings.hideWhilePlaying) this.window()?.hide();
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
    if (this.settings.hideWhilePlaying && !this.playing.length) this.window()?.show();
  }

  private async ask(text: string, detail: string, button: string): Promise<boolean> {
    const window = this.window();
    const options = { type: 'warning' as const, message: text, detail, buttons: [button, 'Cancel'], defaultId: 1, cancelId: 1 };
    const { response } = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
    return response === 0;
  }

  private async pick(options: Electron.OpenDialogOptions): Promise<string[]> {
    const window = this.window();
    const { filePaths } = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    return filePaths;
  }

  private async save(options: Electron.SaveDialogOptions): Promise<string | undefined> {
    const window = this.window();
    const { filePath } = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
    return filePath || undefined;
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
      about: [
        ['Version', app.getVersion()],
        ...this.build.facts,
        ['Build', app.isPackaged ? 'Installed app' : 'Development'],
        ['Electron', process.versions.electron],
        ['Chromium', process.versions.chrome],
        ['Node.js', process.versions.node],
        // An Intel build on Apple silicon works, but slowly, and is easy to install by mistake.
        ['System', `${SYSTEMS[process.platform] ?? process.platform} ${process.getSystemVersion()} · ${process.arch}${app.runningUnderARM64Translation ? ' on an ARM computer' : ''}`],
        ['Memory', `${Math.round(os.totalmem() / 1024 ** 3)} GB`],
      ],
    }),

    setSettings: async (patch) => {
      const known = Object.fromEntries(Object.entries(patch).filter(([k, v]) => Object.hasOwn(DEFAULTS, k) && settingFits(k, v, DEFAULTS[k as keyof Settings])));
      this.settings = { ...this.settings, ...known };
      await this.saveConfig();
      this.settingsChanged(this.settings);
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

    openGameDir: async () => {
      const problem = await shell.openPath(paths.root);
      if (problem) throw new Error(problem);
    },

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
      const problem = await shell.openPath(dir);
      if (problem) throw new Error(problem);
    },
    instancePaths: (id) => instancePaths(store.getInstance(id)),
    showInstancePath: async (id, pathId) => {
      const found = (await instancePaths(store.getInstance(id))).find((p) => p.id === pathId);
      if (!found?.exists) throw new Error("That isn't there any more.");
      if (found.kind === 'file') return shell.showItemInFolder(found.path);
      const problem = await shell.openPath(found.path);
      if (problem) throw new Error(problem);
    },
    libraries: (id) => instanceLibraries(store.getInstance(id)),
    showLibrary: async (id, libraryId) => {
      const found = (await instanceLibraries(store.getInstance(id))).libraries.find((l) => l.id === libraryId);
      if (!found?.exists) throw new Error("That isn't there any more.");
      shell.showItemInFolder(found.path);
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
      shell.showItemInFolder(path);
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
    showWorld: async (id, world) => {
      const problem = await shell.openPath(worldFolder(store.getInstance(id).id, world));
      if (problem) throw new Error(problem);
    },
    playerNames: (id, world, ids) => playerNames(store.getInstance(id).id, world, ids),
    screenshots: (id) => store.listScreenshots(store.getInstance(id).id),
    openScreenshot: async (id, file) => {
      const problem = await shell.openPath(join(store.gameDir(store.getInstance(id).id), 'screenshots', plainName(file)));
      if (problem) throw new Error(problem);
    },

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

    runtimes: java.listRuntimes,
    findRuntimes: java.findRuntimes,
    runtimeDetails: java.runtimeDetails,
    showRuntime: async (id) => {
      const { path } = await java.getRuntime(id);
      if (!(await exists(path))) throw new Error('That Java runtime is gone.');
      shell.showItemInFolder(path);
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

    copyText: async (text) => clipboard.writeText(String(text)),
    openExternal: async (url) => {
      const { protocol, hostname } = new URL(url);
      if (protocol !== 'https:' || !EXTERNAL.some((h) => hostname === h || hostname.endsWith(`.${h}`))) throw new Error('That link is not allowed.');
      await shell.openExternal(url);
    },
  });

  /** For the window, which asks the person. */
  readonly api: Api = this.surface({
    names: false,
    ask: (text, detail, button) => this.ask(text, detail, button),
    pick: (options) => this.pick(options),
    save: (options) => this.save(options),
  });

  /** For other programs. */
  readonly program: Api = this.surface(PROGRAM);

  private kind(kind: ContentKind): ContentKind {
    if (!(kind in content.FOLDERS)) throw new Error(`Unknown kind of content: ${kind}`);
    return kind;
  }

  private label(dir: string): string {
    const home = os.homedir();
    return process.platform !== 'win32' && dir.startsWith(`${home}/`) ? `~${dir.slice(home.length)}` : dir;
  }
}
