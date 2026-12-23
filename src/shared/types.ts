/** Everything that crosses the bridge between the main process and the window. */

export type Loader = 'vanilla' | 'fabric' | 'forge' | 'neoforge';
export const LOADERS: Loader[] = ['vanilla', 'fabric', 'forge', 'neoforge'];
export const LOADER_NAMES: Record<Loader, string> = {
  vanilla: 'Vanilla',
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge',
};

export const SCENES = [
  'cherry', 'meadow', 'snow', 'mesa', 'sky', 'ocean', 'desert',
  'nether', 'end', 'retro', 'mush', 'city', 'geode', 'jungle',
] as const;
export type Scene = (typeof SCENES)[number];

/** What the library looks like with no instance selected, and the colors that go with it. 'worlds' shows the worlds that were played last. */
export const LIBRARY_THEMES = ['worlds', 'end', 'nether', 'overworld'] as const;
export type LibraryTheme = (typeof LIBRARY_THEMES)[number];

export type WindowSize = 'default' | 'fullscreen' | `${number}x${number}`;

export interface Instance {
  id: string;
  name: string;
  scene: Scene;
  mc: string;
  loader: Loader;
  /** Empty until the first launch picks the recommended build. */
  loaderVersion?: string;
  ram: number;
  /** 'auto', or the id of a runtime from the runtimes list. */
  java: string;
  window: WindowSize;
  /** For Java. Goes before the main class. */
  jvmArgs: string;
  /** For Minecraft. Goes after the main class. */
  gameArgs: string;
  created: number;
  lastPlayed?: number;
  /** When it was last picked in the window, played or not. */
  lastOpened?: number;
  /** Stays above the others in the list and the grid. */
  pinned?: boolean;
  lastWorld?: string;
  /** Seconds. */
  playtime: number;
  /** Major version, known once the version's metadata has been read. */
  javaMajor?: number;
  pack?: { projectId: string; versionId: string; title: string };
}

export interface NewInstance {
  name: string;
  scene: Scene;
  mc: string;
  loader: Loader;
  loaderVersion?: string;
  ram: number;
}

export type InstancePatch = Partial<
  Pick<Instance, 'name' | 'scene' | 'ram' | 'java' | 'window' | 'jvmArgs' | 'gameArgs' | 'pinned'>
>;

export interface Settings {
  /** 'advanced' adds paths and technical details to what 'default' shows. */
  mode: 'default' | 'advanced';
  theme: 'system' | 'light' | 'dark';
  /** Takes the color of the instance you are looking at. Without it, the colors are always those of the library's theme. */
  adaptiveColors: boolean;
  corners: 'squared' | 'rounded';
  /** Draws text, controls and pictures a little smaller. */
  compact: boolean;
  view: 'world' | 'grid';
  libraryTheme: LibraryTheme;
  /** What the library orders the instances by. */
  sort: 'played' | 'created' | 'opened' | 'version';
  /** What the library divides the instances by. */
  group: 'played' | 'loader' | 'version' | 'none';
  /** The same two for the list of servers, where played stands for started. */
  serverSort: Settings['sort'];
  serverGroup: Settings['group'];
  /** The Minecraft versions that are also at the top of the list of versions. */
  starredVersions: string[];
  /** Whether the narrow bar along the bottom of the window is shown. */
  statusBar: boolean;
  ram: number;
  jvmArgs: string;
  gameArgs: string;
  window: WindowSize;
  checkFiles: boolean;
  tray: boolean;
  openConsole: boolean;
  pauseDownloads: boolean;
  hideWhilePlaying: boolean;
  onboarded: boolean;
}

export interface Account {
  id: string;
  name: string;
  /** Data URL of the 8 x 8 face, when the skin could be read. */
  face?: string;
  active: boolean;
}

export type DeviceCode = { code: string; url: string; expiresAt: number };
export type SignInEvent =
  | { state: 'waiting' }
  | { state: 'done'; name: string }
  | { state: 'failed'; message: string };

export interface McVersion {
  id: string;
  type: 'release' | 'snapshot' | 'old_beta' | 'old_alpha';
  released: string;
}

export interface VersionInfo {
  javaMajor: number;
  javaInstalled: boolean;
  loaders: Record<Loader, boolean>;
  /** Set when a loader list could not be fetched, so "no" is not certain. */
  loadersUnknown: boolean;
}

export interface World {
  /** Folder name for a world, address for a server. */
  id: string;
  name: string;
  kind: 'Survival' | 'Creative' | 'Adventure' | 'Spectator' | 'Hardcore' | 'Server';
  lastPlayed?: number;
  lastBackup?: number;
}

export interface WorldList {
  worlds: World[];
  servers: World[];
  /** Whether this version can open a world directly. */
  quickPlay: boolean;
}

/** Which world is meant: one of an instance, or the one that a server has. */
export type WorldOf = { instance: string; world: string } | { server: string };

export interface WorldSpot {
  x: number;
  y: number;
  z: number;
  /** Such as "minecraft:the_nether". */
  dimension: string;
}

export interface WorldMod {
  id: string;
  /** Only known when the loader wrote it down. */
  version?: string;
}

/** Someone who has been in a world. */
export interface WorldVisitor {
  /** The UUID, or the name in worlds from before 1.7.6. */
  id: string;
  /** Only when this computer knows it. */
  name?: string;
  /** Seconds. */
  played?: number;
}

/** The person whose own world it is. */
export interface WorldPlayer {
  position?: WorldSpot;
  level?: number;
  /** Seconds. */
  played?: number;
  deaths?: number;
}

export interface DimensionChunks {
  /** Such as "minecraft:the_nether", or the folder's name when it has no other. */
  dimension: string;
  count: number;
}

/** What a save says about itself. What it doesn't say is left out. */
export interface WorldDetails {
  path: string;
  /** Whether its level.dat could be read. */
  readable: boolean;
  /** Text, because it can have more digits than a number holds. */
  seed?: string;
  /** The Minecraft version that saved it last. */
  version?: string;
  difficulty?: string;
  /** Whether the difficulty is locked. */
  locked: boolean;
  cheats?: boolean;
  /** Seconds it has been open for. */
  age?: number;
  spawn?: WorldSpot;
  /** Every kind of game that has saved it, such as "vanilla" and "fabric". */
  brands: string[];
  mods: WorldMod[];
  /** Datapacks that are on. Fabric can list mods here too. */
  packs: string[];
  player?: WorldPlayer;
  /** Who played the longest comes first. */
  players: WorldVisitor[];
}

export type ContentKind = 'mod' | 'resourcepack' | 'shader';

export interface ContentItem {
  /** File name on disk without the .disabled suffix. */
  file: string;
  kind: ContentKind;
  name: string;
  about: string;
  version: string;
  enabled: boolean;
  source: 'Modrinth' | 'Local file';
  projectId?: string;
  update?: { versionId: string; version: string };
}

export interface Screenshot {
  file: string;
  taken: number;
  url: string;
}

export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';
export interface LogLine {
  time: string;
  level: LogLevel;
  text: string;
}

export interface LaunchStep {
  id: 'client' | 'libraries' | 'assets' | 'runtime' | 'loader';
  label: string;
  value: string;
}

/** A piece of a command: plain text, or something shown by a short name. Without a path, the name is all there is to know. */
export type CommandPart = string | { name: string; path?: string };

export interface Session {
  instanceId: string;
  phase: 'launching' | 'running' | 'ended';
  title: string;
  pct: number;
  step: LaunchStep['id'] | '';
  steps: LaunchStep[];
  startedAt?: number;
  /** The full command that starts the game, a line for each parameter, with the sign-in token left out. Set once it is known. */
  command?: CommandPart[][];
  /** Set once the game has closed or a launch has failed. */
  exitCode?: number | null;
  error?: string;
  demo?: boolean;
}

/** A Minecraft server that runs on this computer. */
export interface Server {
  id: string;
  name: string;
  scene: Scene;
  mc: string;
  loader: Loader;
  /** Empty until the first start picks the recommended build. */
  loaderVersion?: string;
  ram: number;
  created: number;
  lastStarted?: number;
  /** When it was last picked in the window, started or not. */
  lastOpened?: number;
  /** The Java it was last started with. */
  javaMajor?: number;
}

/** The loaders a server can have so far. */
export const SERVER_LOADERS: Loader[] = ['vanilla', 'fabric', 'forge'];

export interface NewServer {
  name: string;
  scene: Scene;
  mc: string;
  loader: Loader;
  loaderVersion?: string;
  ram: number;
  /** Whether the person agreed to Mojang's EULA. A server doesn't start without it. */
  eula: boolean;
  /** A server pack to unpack into it: the path from pickServerPack. */
  pack?: string;
  /** A world to start with. It is copied. */
  world?: { instanceId: string; world: string };
}

export type ServerPatch = Partial<Pick<Server, 'name' | 'scene' | 'ram'>>;

/** What a server pack says about itself. What it doesn't say is left out. */
export interface ServerPack {
  path: string;
  name: string;
  mc?: string;
  loader?: Loader;
  loaderVersion?: string;
}

/** The port a server has unless it is told otherwise. The game fills it in by itself. */
export const DEFAULT_PORT = 25565;
export const GAME_MODES = ['survival', 'creative', 'adventure', 'spectator'] as const;
export const DIFFICULTIES = ['peaceful', 'easy', 'normal', 'hard'] as const;

/** The part of server.properties that can be changed in the launcher. */
export interface ServerOptions {
  port: number;
  gamemode: (typeof GAME_MODES)[number];
  difficulty: (typeof DIFFICULTIES)[number];
  maxPlayers: number;
  /** Whether only players on the whitelist can join. */
  whitelist: boolean;
}

export interface ServerSession {
  serverId: string;
  /** Preparing is before the server's own process runs, and starting is until it says that it is ready. */
  phase: 'preparing' | 'starting' | 'running' | 'stopping' | 'ended';
  /** When Start was pressed. */
  begun: number;
  title: string;
  pct: number;
  port: number;
  /** Where others on the same network find it, the most likely one first. */
  addresses: string[];
  /** Who is playing on it. */
  players: string[];
  startedAt?: number;
  /** Set when it couldn't start or closed by itself. */
  error?: string;
}

export interface Runtime {
  id: string;
  major: number;
  build: string;
  /** Whether XLauncher downloaded it. */
  managed: boolean;
  /** Whether it was already on this computer and nobody added it here. */
  found?: boolean;
  arch: string;
  path: string;
}

/** How long to wait, in milliseconds, before looking through the computer for Java again without being asked. */
export const JAVA_RECHECK = 5 * 60_000;

/** What it takes a moment to find out about a runtime. */
export interface RuntimeDetails {
  /** Whether it starts on this computer. Without that, it can't be asked for the values below. */
  runs: boolean;
  home: string;
  fullVersion?: string;
  vendor?: string;
  vm?: string;
  /** Mojang's name for it, when XLauncher installed it. */
  component?: string;
  /** Bytes, when XLauncher installed it. */
  size?: number;
}

export interface InstancePath {
  id: string;
  label: string;
  path: string;
  kind: 'folder' | 'file';
  /** Whether other instances use it too. */
  shared: boolean;
  exists: boolean;
}

/** A library the game starts with. */
export interface GameLibrary {
  /** Its full Maven name, such as "org.lwjgl:lwjgl:3.3.3:natives-macos". */
  id: string;
  group: string;
  name: string;
  version: string;
  /** Which of its files this is, when there are several. */
  classifier?: string;
  /** What brings it along: "Minecraft", the name of the mod loader, or "XLauncher". */
  from: string;
  path: string;
  /** Bytes, when known. */
  size?: number;
  /** Whether it has been downloaded. */
  exists: boolean;
}

export interface LibraryList {
  libraries: GameLibrary[];
  /** False while the mod loader's own are missing, because it is only installed at the first launch. */
  complete: boolean;
}

export type ProjectType = 'modpack' | 'mod' | 'resourcepack' | 'shader';

export interface SearchQuery {
  type: ProjectType;
  text: string;
  categories: string[];
  loader?: Loader;
  mc?: string;
  sort: 'relevance' | 'downloads' | 'follows' | 'newest' | 'updated';
  offset: number;
}

export interface Project {
  id: string;
  slug: string;
  type: ProjectType;
  title: string;
  about: string;
  author: string;
  icon?: string;
  downloads: number;
  categories: string[];
  loaders: string[];
  mc?: string;
  scene: Scene;
}

export interface SearchResult {
  hits: Project[];
  total: number;
}

export interface Job {
  id: string;
  title: string;
  /** The Modrinth project being installed, when there is one. */
  projectId?: string;
  instanceId?: string;
  pct: number;
  state: 'running' | 'paused' | 'done' | 'failed';
  error?: string;
}

export interface Snapshot {
  instances: Instance[];
  settings: Settings;
  accounts: Account[];
  sessions: Session[];
  servers: Server[];
  serverSessions: ServerSession[];
  jobs: Job[];
  signInReady: boolean;
  gameDir: string;
  gameDirLabel: string;
  platform: NodeJS.Platform;
  arch: string;
  totalMemory: number;
  /** The version as shown in the app, with the commit when it isn't a tagged release. */
  version: string;
  /** Label and value pairs for the About window: whatever helps to look into a problem. */
  about: [label: string, value: string][];
}

export interface Events {
  instances: Instance[];
  settings: Settings;
  accounts: Account[];
  session: Session;
  servers: Server[];
  serverSession: ServerSession;
  job: Job;
  /** With the id of an instance or a server. */
  log: { id: string; lines: LogLine[] };
  signIn: SignInEvent;
  command: Command;
  gameDir: { path: string; label: string };
}

/** What a copy of an instance is called. A long name is cut, so the copy never ends up with the same one. */
export const copyName = (name: string) => `${name.slice(0, 55).trimEnd()} copy`;

/** What the menus can ask for. New is an instance or a server, whichever the open tab is about. */
export type Command =
  | 'library' | 'grid' | 'world' | 'discover' | 'servers' | 'settings' | 'previous-tab' | 'next-tab' | 'new' | 'new-instance' | 'new-server' | 'palette' | 'play' | 'stop' | 'about';

export interface Api {
  snapshot(): Promise<Snapshot>;
  setSettings(patch: Partial<Settings>): Promise<void>;
  chooseGameDir(): Promise<void>;
  openGameDir(): Promise<void>;

  versions(): Promise<McVersion[]>;
  versionInfo(mc: string): Promise<VersionInfo>;

  createInstance(input: NewInstance): Promise<Instance>;
  updateInstance(id: string, patch: InstancePatch): Promise<void>;
  /** Remembers that the instance was opened just now. */
  markOpened(id: string): Promise<void>;
  /** Makes a copy under the name from copyName. Its worlds only come along when asked for. */
  duplicateInstance(id: string, worlds: boolean): Promise<Instance>;
  /** Asks first. Resolves to whether the instance was deleted. */
  deleteInstance(id: string): Promise<boolean>;
  instanceSize(id: string): Promise<number>;
  /** A SHA-256 of what the instance runs, or null before its first launch has settled the loader version. */
  instanceHash(id: string): Promise<string | null>;
  openFolder(id: string, sub?: 'root' | 'mods' | 'saves' | 'screenshots' | 'logs'): Promise<void>;
  /** The instance's own folder comes first, then the game folder in it. */
  instancePaths(id: string): Promise<InstancePath[]>;
  /** Opens a folder, or shows a file in its folder. Takes the id of an entry from instancePaths. */
  showInstancePath(id: string, pathId: string): Promise<void>;
  libraries(id: string): Promise<LibraryList>;
  /** Shows a library in its folder. Takes the id of an entry from libraries. */
  showLibrary(id: string, libraryId: string): Promise<void>;

  /** Opens a file dialog when no path is given. Resolves to null when cancelled. */
  importPack(path?: string): Promise<Instance | null>;
  exportPack(id: string): Promise<string | null>;
  /** Shows an exported modpack in its folder. Takes a path that exportPack returned since the app started. */
  showExport(path: string): Promise<void>;

  launch(id: string, target?: { world?: string; server?: string }): Promise<void>;
  stop(id: string): Promise<void>;
  log(id: string): Promise<LogLine[]>;

  worlds(id: string): Promise<WorldList>;
  backupWorld(id: string, world: string): Promise<string>;
  /** Resolves to null for a server that has no world yet, or hasn't saved it. */
  worldDetails(of: WorldOf): Promise<WorldDetails | null>;
  worldSize(of: WorldOf): Promise<number>;
  /** The chunks saved in each dimension, the most first. Counts the half-made ones at the edges too. */
  worldChunks(of: WorldOf): Promise<DimensionChunks[]>;
  showWorld(of: WorldOf): Promise<void>;
  /** Finds the names that belong to the UUIDs of players in a world. The ones nobody knows are left out. */
  playerNames(of: WorldOf, ids: string[]): Promise<Record<string, string>>;
  screenshots(id: string): Promise<Screenshot[]>;
  openScreenshot(id: string, file: string): Promise<void>;

  /** Opens a file dialog. Resolves to null when cancelled. */
  pickServerPack(): Promise<ServerPack | null>;
  createServer(input: NewServer): Promise<Server>;
  updateServer(id: string, patch: ServerPatch): Promise<void>;
  /** Remembers that the server was opened just now. */
  markServerOpened(id: string): Promise<void>;
  /** Asks first. Resolves to whether the server was deleted. */
  deleteServer(id: string): Promise<boolean>;
  /** Bytes, with its world and mods. */
  serverSize(id: string): Promise<number>;
  serverOptions(id: string): Promise<ServerOptions>;
  /** Only while the server is off, as it reads them when it starts. */
  setServerOptions(id: string, patch: Partial<ServerOptions>): Promise<ServerOptions>;
  startServer(id: string): Promise<void>;
  /** Lets the server save its world and close. */
  stopServer(id: string): Promise<void>;
  /** Asks first, then ends the server without waiting for it to save. */
  killServer(id: string): Promise<void>;
  serverCommand(id: string, text: string): Promise<void>;
  serverLog(id: string): Promise<LogLine[]>;
  openServerFolder(id: string, sub?: 'root' | 'mods' | 'logs'): Promise<void>;

  content(id: string, kind: ContentKind): Promise<ContentItem[]>;
  checkUpdates(id: string, kind: ContentKind): Promise<ContentItem[]>;
  toggleContent(id: string, kind: ContentKind, file: string, on: boolean): Promise<void>;
  updateContent(id: string, kind: ContentKind, files: string[]): Promise<void>;
  removeContent(id: string, kind: ContentKind, file: string): Promise<boolean>;
  addLocalContent(id: string, kind: ContentKind): Promise<number>;

  search(query: SearchQuery): Promise<SearchResult>;
  installProject(project: Project, instanceId?: string): Promise<void>;
  /** Project ids already present in an instance. */
  installedProjects(id: string): Promise<string[]>;

  runtimes(): Promise<Runtime[]>;
  /** The same list, after looking through this computer for Java. Without force, it only looks when the last time is JAVA_RECHECK ago. */
  findRuntimes(force?: boolean): Promise<Runtime[]>;
  runtimeDetails(id: string): Promise<RuntimeDetails>;
  showRuntime(id: string): Promise<void>;
  addRuntime(): Promise<Runtime | null>;
  removeRuntime(id: string): Promise<void>;

  startSignIn(): Promise<DeviceCode>;
  cancelSignIn(): Promise<void>;
  switchAccount(id: string): Promise<void>;
  signOut(id: string): Promise<void>;

  copyText(text: string): Promise<void>;
  openExternal(url: string): Promise<void>;
}

export const API_METHODS: (keyof Api)[] = [
  'snapshot', 'setSettings', 'chooseGameDir', 'openGameDir', 'versions', 'versionInfo',
  'createInstance', 'updateInstance', 'markOpened', 'duplicateInstance', 'deleteInstance', 'instanceSize', 'instanceHash', 'openFolder',
  'instancePaths', 'showInstancePath', 'libraries', 'showLibrary',
  'importPack', 'exportPack', 'showExport', 'launch', 'stop', 'log',
  'worlds', 'backupWorld', 'worldDetails', 'worldSize', 'worldChunks', 'showWorld', 'playerNames', 'screenshots', 'openScreenshot',
  'pickServerPack', 'createServer', 'updateServer', 'markServerOpened', 'deleteServer', 'serverSize', 'serverOptions', 'setServerOptions',
  'startServer', 'stopServer', 'killServer', 'serverCommand', 'serverLog', 'openServerFolder',
  'content', 'checkUpdates', 'toggleContent', 'updateContent', 'removeContent', 'addLocalContent',
  'search', 'installProject', 'installedProjects',
  'runtimes', 'findRuntimes', 'runtimeDetails', 'showRuntime', 'addRuntime', 'removeRuntime',
  'startSignIn', 'cancelSignIn', 'switchAccount', 'signOut', 'copyText', 'openExternal',
];
