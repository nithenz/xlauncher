import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import { app, clipboard, dialog, powerSaveBlocker, shell, type BrowserWindow } from 'electron';
import type {
  Api, ContentKind, Events, Instance, Job, LogLine, Project, ServerPack, ServerSession, Session, Settings, VersionInfo, WorldOf,
} from '@shared/types';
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
import { readServerPack } from './core/server-files';
import { ServerRunner } from './core/server-run';
import * as servers from './core/servers';
import { instanceWorld, playerNames, worldChunks, worldDetails, worldSize, type SavedWorld } from './core/worlds';
import { openZip } from './core/zip';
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
  serverSort: 'played',
  serverGroup: 'played',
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
  /** The server packs that were picked. Only these can be unpacked, not any path the window asks for. */
  private readonly packs = new Set<string>();
  private readonly runner = new ServerRunner({
    session: (session, moved) => {
      this.emit('serverSession', session);
      if (moved) this.hostingChanged();
    },
    log: (id, line) => this.log(id, line),
  });
  /** Set while a server runs. */
  private awake?: number;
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
    servers.onServersChanged(() => this.emit('servers', servers.listServers()));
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
    await servers.loadServers();
    await this.accounts.load();
    this.settingsChanged(this.settings);
  }

  async dispose(): Promise<void> {
    clearInterval(this.clock);
    await this.countPlaytime();
    await this.runner.stopAll();
  }

  get playing(): Session[] {
    return [...this.running.values()].filter((r) => r.session.phase === 'running').map((r) => r.session);
  }

  /** The servers that are on, or on their way there or back. */
  get hosting(): ServerSession[] {
    return this.runner.active;
  }

  /** Asks before the launcher quits, because that stops the servers it runs. */
  async mayQuit(): Promise<boolean> {
    const names = this.hosting.map((s) => servers.getServer(s.serverId).name);
    if (!names.length) return true;
    return this.ask(
      names.length === 1 ? `Stop ${names[0]} and quit?` : `Stop ${names.length} servers and quit?`,
      'Everyone playing on it is disconnected. The world is saved first, which can take a moment.', 'Stop and quit',
    );
  }

  private hostingChanged() {
    // Friends would lose the connection if the computer went to sleep. The screen can still turn off.
    if (this.hosting.length) this.awake ??= powerSaveBlocker.start('prevent-app-suspension');
    else if (this.awake !== undefined) {
      powerSaveBlocker.stop(this.awake);
      this.awake = undefined;
    }
    this.activityChanged();
  }

  private serverOff(id: string) {
    if (this.runner.isActive(id)) throw new Error('Stop the server first.');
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
      this.emit('log', { id, lines: batch });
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
      child.once('error', (error: NodeJS.ErrnoException) => reject(new Error(java.startProblem(error))));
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

  readonly api: Api = {
    snapshot: async () => ({
      instances: store.listInstances(),
      settings: this.settings,
      accounts: this.accounts.list(),
      sessions: [...this.running.values()].map((r) => r.session),
      servers: servers.listServers(),
      serverSessions: this.runner.sessions,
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
      const known = Object.fromEntries(Object.entries(patch).filter(([k, v]) => {
        const usual = DEFAULTS[k as keyof Settings];
        return k in DEFAULTS && typeof v === typeof usual && Array.isArray(v) === Array.isArray(usual);
      }));
      this.settings = { ...this.settings, ...known };
      await this.saveConfig();
      this.settingsChanged(this.settings);
      this.updateGate();
      this.emit('settings', this.settings);
    },

    chooseGameDir: async () => {
      if ([...this.running.values()].some((r) => r.session.phase !== 'ended')) throw new Error('Close the game first.');
      if (this.hosting.length) throw new Error('Stop your servers first.');
      const [dir] = await this.pick({ title: 'Choose the game folder', properties: ['openDirectory', 'createDirectory'] });
      if (!dir) return;
      // A folder with other things in it gets its own subfolder, so nothing gets mixed up.
      const ours = await exists(join(dir, 'instances'));
      const empty = !(await folderSize(dir).catch(() => 0));
      await setRoot(ours || empty ? dir : join(dir, 'XLauncher'));
      await store.loadInstances();
      await servers.loadServers();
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
      const sure = await this.ask(`Delete ${name}?`, 'This removes its mods, worlds, backups and screenshots for good.', 'Delete');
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
      const [picked] = path ? [path] : await this.pick({
        title: 'Import a modpack', properties: ['openFile'], filters: [{ name: 'Modpack', extensions: ['mrpack', 'zip'] }],
      });
      return picked ? this.importFrom(picked) : null;
    },
    exportPack: async (id) => {
      const instance = store.getInstance(id);
      const options = {
        defaultPath: `${instance.name.replace(/[/\\:*?"<>|]/g, '')}.mrpack`,
        filters: [{ name: 'Modrinth modpack', extensions: ['mrpack'] }],
      };
      const window = this.window();
      const { filePath } = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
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
    log: (id) => this.readLog(id, store.gameDir(store.getInstance(id).id)),

    worlds: async (id) => {
      const instance = store.getInstance(id);
      const [list, quickPlay] = await Promise.all([store.listWorlds(id), canQuickPlay(instance.mc)]);
      return { ...list, quickPlay };
    },
    backupWorld: (id, world) => store.backupWorld(store.getInstance(id).id, world),
    worldDetails: async (of) => {
      if (!('server' in of)) return worldDetails(await this.world(of));
      return servers.serverWorldDetails(of.server, this.runner.isActive(of.server));
    },
    worldSize: async (of) => worldSize(await this.world(of)),
    worldChunks: async (of) => worldChunks(await this.world(of)),
    showWorld: async (of) => {
      const problem = await shell.openPath((await this.world(of)).folder);
      if (problem) throw new Error(problem);
    },
    playerNames: async (of, ids) => playerNames(await this.world(of), ids),
    screenshots: (id) => store.listScreenshots(store.getInstance(id).id),
    openScreenshot: async (id, file) => {
      const problem = await shell.openPath(join(store.gameDir(store.getInstance(id).id), 'screenshots', plainName(file)));
      if (problem) throw new Error(problem);
    },

    pickServerPack: async () => {
      const [path] = await this.pick({ title: 'Choose a server pack', properties: ['openFile'], filters: [{ name: 'Server pack', extensions: ['zip'] }] });
      if (!path) return null;
      const zip = await openZip(path).catch(() => {
        throw new Error("That file isn't a zip.");
      });
      let pack: ServerPack;
      try {
        pack = await readServerPack(zip, path);
      } finally {
        zip.close();
      }
      this.packs.add(path);
      return pack;
    },
    createServer: async (input) => {
      if (input.pack && !this.packs.has(input.pack)) throw new Error('Choose the server pack again.');
      // A world that is being played is only half saved.
      if (input.world) this.busy(input.world.instanceId);
      return servers.createServer(input);
    },
    updateServer: async (id, patch) => void (await servers.patchServer(id, servers.cleanServerPatch(patch))),
    markServerOpened: async (id) => void (await servers.patchServer(id, { lastOpened: Date.now() })),
    deleteServer: async (id) => {
      this.serverOff(id);
      const { name } = servers.getServer(id);
      const sure = await this.ask(`Delete ${name}?`, 'This removes its world, mods and settings for good.', 'Delete');
      if (!sure) return false;
      this.serverOff(id);
      await servers.deleteServer(id);
      this.runner.forget(id);
      this.logs.delete(id);
      return true;
    },
    serverSize: (id) => folderSize(servers.serverDir(servers.getServer(id).id)),
    serverOptions: servers.serverOptions,
    setServerOptions: async (id, patch) => {
      this.serverOff(id);
      return servers.setServerOptions(id, patch);
    },
    startServer: async (id) => {
      if (this.runner.isActive(servers.getServer(id).id)) return;
      this.logs.set(id, []);
      await this.runner.start(id, this.settings.checkFiles);
    },
    stopServer: async (id) => this.runner.stop(id),
    killServer: async (id) => {
      const { name } = servers.getServer(id);
      if (await this.ask(`Force ${name} to stop?`, 'Everything since the last save is lost.', 'Force stop')) this.runner.kill(id);
    },
    serverCommand: async (id, text) => this.runner.command(id, String(text)),
    serverLog: (id) => this.readLog(id, servers.serverDir(servers.getServer(id).id)),
    openServerFolder: async (id, sub = 'root') => {
      const names = { root: '', mods: 'mods', logs: 'logs' };
      if (!(sub in names)) return;
      const dir = join(servers.serverDir(servers.getServer(id).id), names[sub]);
      await mkdir(dir, { recursive: true });
      const problem = await shell.openPath(dir);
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
      const sure = await this.ask(`Remove ${file}?`, `It is deleted from ${store.getInstance(id).name}.`, 'Remove');
      if (sure) await content.removeContent(id, this.kind(kind), file);
      return sure;
    },
    addLocalContent: async (id, kind) => {
      const folder = join(store.gameDir(store.getInstance(id).id), content.FOLDERS[this.kind(kind)]);
      const extension = kind === 'mod' ? 'jar' : 'zip';
      const picked = await this.pick({ title: 'Add files', properties: ['openFile', 'multiSelections'], filters: [{ name: extension, extensions: [extension] }] });
      return content.copyIn(picked, folder);
    },

    search: modrinth.search,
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
    addRuntime: async () => {
      const [picked] = await this.pick({ title: 'Choose a Java folder', properties: ['openDirectory', 'openFile', 'treatPackageAsDirectory'] });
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
  };

  private async world(of: WorldOf): Promise<SavedWorld> {
    return 'server' in of ? servers.serverWorld(of.server) : instanceWorld(store.getInstance(of.instance).id, of.world);
  }

  /** What was logged since the launcher started, or else the log file from the last time. */
  private async readLog(id: string, dir: string): Promise<LogLine[]> {
    const live = this.logs.get(id);
    if (live?.length) return live;
    const file = join(dir, 'logs', 'latest.log');
    const info = await stat(file).catch(() => undefined);
    if (!info || info.size > 32 * 1024 ** 2) return [];
    const lines: LogLine[] = [];
    for (const line of (await readFile(file, 'utf8')).split(/\r?\n/)) if (line.trim()) lines.push(parsePlain(line, lines.at(-1)));
    return lines.slice(-LOG_LIMIT);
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
