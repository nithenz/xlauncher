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
export const WINDOW_SIZE = /^(default|fullscreen|\d{3,5}x\d{3,5})$/;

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
  /** The Claude model that writes mods in Studio, by the id Anthropic gives it. */
  studioModel: string;
  /**
   * Whether the player agrees to Minecraft's EULA for the server that Studio starts to test a mod in a
   * world. Mojang's server only runs for someone who does, and nobody can agree in the player's place.
   */
  studioEula: boolean;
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
  /** Empty when the project wasn't found by searching, because Modrinth only names the author there. */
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
  /** The Studio project being built, when it is one. */
  studioId?: string;
  pct: number;
  state: 'running' | 'paused' | 'done' | 'failed';
  error?: string;
}

/** What Studio can make. Data packs and resource packs come after mods. */
export const STUDIO_KINDS = ['mod'] as const;
export type StudioKind = (typeof STUDIO_KINDS)[number];

/** Something that is being made in Studio. Its files are a folder of their own, laid out as mod projects usually are. */
export interface StudioProject {
  id: string;
  name: string;
  kind: StudioKind;
  /** What the game knows the mod by: lower case letters, digits and underscores. */
  modId: string;
  /** The instance it is built for and tried in. What it is built against is exactly what that instance runs. */
  instanceId: string;
  created: number;
  /** When it was last built, and whether that worked. */
  built?: { at: number; ok: boolean };
  /** Where its files are. Not saved with the project, because it moves with the game folder. */
  folder: string;
}

export interface NewStudioProject {
  name: string;
  instanceId: string;
  kind?: StudioKind;
}

/** Something the compiler found. */
export interface StudioProblem {
  /** Inside the project, with forward slashes. Empty when it isn't about one file. */
  file: string;
  line: number;
  /** Whether it kept the build from working. Anything else is a remark. */
  error: boolean;
  text: string;
}

export interface StudioBuild {
  ok: boolean;
  problems: StudioProblem[];
  /** The name of the file that was put into the instance's mods. */
  file?: string;
  seconds: number;
}

/**
 * How a try in the game went. "ignored" is a game that started fine but without the mod, and
 * "closed" one that ended before it said either way.
 */
export type StudioOutcome = 'loaded' | 'crashed' | 'ignored' | 'closed' | 'timeout';

export interface StudioTest {
  build: StudioBuild;
  /** Left out when it didn't build, so nothing was started. */
  outcome?: StudioOutcome;
  /** What the game's log says about it: the lines that tell what went wrong, or else the last ones. */
  log: LogLine[];
}

/** The kinds of recipe the Visual view can show and change. Others are listed, and left as they are. */
export const STUDIO_RECIPE_TYPES = ['shaped', 'shapeless', 'smelting', 'blasting', 'smoking', 'campfire_cooking', 'stonecutting'] as const;
export type StudioRecipeType = (typeof STUDIO_RECIPE_TYPES)[number];

/** A recipe the way the Visual view shows it. Whatever else its file says is kept when it is saved. */
export interface StudioRecipeForm {
  type: StudioRecipeType;
  /**
   * What goes in, each as an item's id such as minecraft:diamond, or a tag with # in front. Shaped: the nine
   * places of the grid, row after row, empty ones as ''. Shapeless: up to nine. Every other kind: one.
   */
  cells: string[];
  /** The item that comes out, and how many. */
  result: string;
  count: number;
  /** For what is cooked: how long it takes, in the game's ticks of a 20th of a second, and the experience it gives. */
  ticks?: number;
  xp?: number;
}

/** An item or a block of the mod, found by the files that say how it looks. */
export interface StudioThing {
  kind: 'item' | 'block';
  /** As the game knows it: ruby_mod:ruby. */
  id: string;
  /** What the player reads, from the English translations. Missing when there is none. */
  name?: string;
  /** Its texture's file in the project, when it has one there. */
  texture?: string;
  /** Where its texture belongs when the file is missing, so one can be drawn. */
  textureAt?: string;
  /** Whether the mod's code names it. Without that, the game doesn't have it. */
  inCode: boolean;
  /** Whether it was added in the Visual view, which can then remove it too. */
  visual: boolean;
}

export interface StudioRecipe {
  /** As the game knows it: ruby_mod:ruby_from_redstone. */
  id: string;
  /** Its file, from the project's folder. */
  path: string;
  /** Its kind as the file has it: minecraft:crafting_shaped. Empty when the file doesn't say. */
  kind: string;
  /** Missing when the Visual view can't show it without losing some of it. Then text is what the file holds. */
  form?: StudioRecipeForm;
  text?: string;
}

export interface StudioTexture {
  /** Its file, from the project's folder. */
  path: string;
  /** As models name it: ruby_mod:item/ruby. */
  id: string;
  width: number;
  height: number;
  /** The file itself in base64, to show it. Missing when it is too big for that. */
  png?: string;
}

/** What a mod has that the Visual view shows: read from the project's files every time, so it is whatever they hold now. */
export interface StudioVisual {
  things: StudioThing[];
  recipes: StudioRecipe[];
  textures: StudioTexture[];
  /** Why nothing can be added right now. Missing when it can. */
  cannotAdd?: string;
  /** Files that can't be read, each with what is wrong with it. */
  problems: string[];
}

/** A picture as its pixels: four bytes for each, red, green, blue and how solid it is, row after row, in base64. */
export interface StudioPicture {
  width: number;
  height: number;
  rgba: string;
}

/** The biggest texture the Visual view's editor takes, in pixels on each side. */
export const STUDIO_EDIT_SIDE = 128;

/** One change made in the Visual view. */
export type StudioChange =
  /** What the player reads for an item or a block. */
  | { type: 'name'; id: string; name: string }
  /** A texture, drawn anew. The path is one a StudioTexture or a StudioThing gave. */
  | { type: 'texture'; path: string; picture: StudioPicture }
  /** A recipe, new or changed. */
  | { type: 'recipe'; id: string; form: StudioRecipeForm }
  | { type: 'removeRecipe'; id: string }
  /** A new item or block with this name, which it gets its id from. */
  | { type: 'add'; kind: 'item' | 'block'; name: string }
  /** Takes out an item or a block that was added in the Visual view, with its files. */
  | { type: 'remove'; id: string };

export interface StudioChanged {
  visual: StudioVisual;
  /** The id of what was added. */
  made?: string;
  /** False when the person was asked and said no. */
  done: boolean;
}

/** One test in a world: a small scene the mod's own test code set up, and whether what it checks came true. */
export interface StudioWorldCase {
  name: string;
  ok: boolean;
  /** Whether it has to pass. One that needn't is told about when it fails, and the rest still count as passed. */
  required: boolean;
  seconds?: number;
  /** What it said when it failed. */
  message?: string;
}

/**
 * How the tests in a world went. "crashed" is a server that stopped before it had run them, and
 * "none" one that ended fine without having run any.
 */
export type StudioWorldOutcome = 'passed' | 'failed' | 'crashed' | 'timeout' | 'none';

export interface StudioWorldTest {
  build: StudioBuild;
  /** Left out when the mod or its tests didn't build, so no server was started. */
  outcome?: StudioWorldOutcome;
  tests: StudioWorldCase[];
  /** What kept the tests from building, and remarks on what the server showed that the mod's files lack. */
  problems: StudioProblem[];
  /** What the mod registered with the game, as the server saw it. Left out when the server didn't say. */
  registered?: { items: string[]; blocks: string[] };
  /** What the server's log says about it: the lines that tell what went wrong, or what it remarked about the mod. */
  log: LogLine[];
}

/** The Claude model Studio uses until another is picked in the settings. */
export const STUDIO_MODEL = 'claude-opus-5-6';

/** The most that can be asked of the AI at once, in characters. */
export const STUDIO_PROMPT_LIMIT = 8000;

/** The models the settings offer. Any other id that Anthropic knows works too, set with xlmc. */
export const STUDIO_MODELS: [id: string, name: string][] = [
  ['claude-opus-5-6', 'Claude Opus 5.6'], ['claude-fable-5-2', 'Claude Fable 5.2'], ['claude-sonnet-5-6', 'Claude Sonnet 5.6'], ['claude-haiku-5-5', 'Claude Haiku 5.5'],
];

/** How much the AI thinks before it acts. More is slower and costs more, and isn't always better. */
export const STUDIO_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type StudioEffort = (typeof STUDIO_EFFORTS)[number];

/** What the launcher says about the player's Anthropic API key. Never the key itself: nothing gives that back. */
export interface StudioKey {
  set: boolean;
  /** The end of the key, to tell one from another. */
  hint?: string;
  /** Where it is kept: encrypted with the system's keychain, or in a file only its owner can read where there is no keychain. */
  kept?: 'keychain' | 'file';
}

/** What Anthropic said when asked whether the key works. */
export interface StudioKeyCheck {
  ok: boolean;
  /** The model that was asked about. */
  model: string;
  /** Why not, in words meant for a person. */
  problem?: string;
}

/** What the AI can do. It has no shell: this list is all of it. */
export const STUDIO_TOOLS = [
  'read_guide', 'list_files', 'search_files', 'read_file', 'write_file', 'edit_file', 'delete_file', 'draw_texture', 'preview_model', 'search_game', 'read_game', 'read_game_code', 'build', 'test_in_game', 'test_in_world',
] as const;
export type StudioTool = (typeof STUDIO_TOOLS)[number];

/** One thing the AI did during a run, or something it remarked on the way. */
export interface StudioStep {
  id: string;
  tool: StudioTool | 'note';
  /** What it is doing, in a few words for a person. For a note, what it said. */
  title: string;
  state: 'running' | 'done' | 'failed';
  /** What came of it, in a line. */
  result?: string;
  /** The file in the project it is about, with forward slashes. */
  file?: string;
  /** Set once a build is over, by itself or as the first part of a try. */
  build?: StudioBuild;
  /** Set once a try in the game is over. */
  outcome?: StudioOutcome;
  started: number;
  ended?: number;
}

/** What a run has used of the player's Anthropic account so far, in tokens. */
export interface StudioUsage {
  /** How many times the model was asked. */
  turns: number;
  input: number;
  output: number;
  /** Input that was read from Anthropic's cache, at a fraction of the price. */
  cacheRead: number;
  cacheWrite: number;
}

/** The AI working on one request for a project: it writes, builds, tries the mod in the game and fixes it until it is done. */
export interface StudioRun {
  id: string;
  projectId: string;
  /** What the player asked for. */
  prompt: string;
  /** The model that was asked. When Anthropic's own safeguards passed a request on to another model, the one that answered last. */
  model: string;
  state: 'running' | 'done' | 'failed' | 'stopped';
  started: number;
  ended?: number;
  steps: StudioStep[];
  /** What the AI said to the player. It grows while the run goes on. */
  answer: string;
  /** Why it failed or stopped, in words meant for a person. */
  error?: string;
  usage: StudioUsage;
}

export interface StudioRunOptions {
  /** Another model than the one in the settings, for this run only. */
  model?: string;
  effort?: StudioEffort;
}

/** How a run is going. Every one names its run and project, so a listener can tell runs apart. */
export type StudioRunEvent = { runId: string; projectId: string } & (
  /** It started or ended: the whole run as it is now. */
  | { type: 'run'; run: StudioRun }
  /** A step started, or one that was sent before changed. */
  | { type: 'step'; step: StudioStep }
  /**
   * Everything the AI has said so far in the answer it is giving right now. It takes the place of the text
   * before it, and is empty again once that turned out to be a remark on the way, which then arrives as a step.
   */
  | { type: 'text'; text: string }
  | { type: 'usage'; usage: StudioUsage }
);

export interface Snapshot {
  instances: Instance[];
  settings: Settings;
  accounts: Account[];
  sessions: Session[];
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
  job: Job;
  log: { instanceId: string; lines: LogLine[] };
  signIn: SignInEvent;
  /** Every Studio project, whenever one of them changes. */
  studio: StudioProject[];
  /** How the AI is getting on with a Studio project. */
  studioRun: StudioRunEvent;
  command: Command;
  gameDir: { path: string; label: string };
}

/** Written like this so that an event can't be added above and forgotten here. */
const EVENT_NAMES: Record<keyof Events, true> = {
  instances: true, settings: true, accounts: true, session: true, job: true, log: true, signIn: true, studio: true, studioRun: true, command: true, gameDir: true,
};
export const EVENTS = Object.keys(EVENT_NAMES) as (keyof Events)[];

/** What a copy of an instance is called. A long name is cut, so the copy never ends up with the same one. */
export const copyName = (name: string) => `${name.slice(0, 55).trimEnd()} copy`;

export type Command =
  | 'library' | 'grid' | 'world' | 'discover' | 'studio' | 'settings' | 'previous-tab' | 'next-tab' | 'new-instance' | 'palette' | 'play' | 'stop' | 'about';

/**
 * Everything the launcher can be asked to do. The window calls it, and so do other programs, through
 * the socket in control.ts. A few methods say they take a path "from a program". There the window
 * always gets a file dialog, and a program, which can't be shown one, gives the full path.
 */
export interface Api {
  snapshot(): Promise<Snapshot>;
  setSettings(patch: Partial<Settings>): Promise<void>;
  /** Takes the folder from a program. One that already has other things in it gets a subfolder for the game. */
  chooseGameDir(path?: string): Promise<void>;
  openGameDir(): Promise<void>;

  versions(): Promise<McVersion[]>;
  versionInfo(mc: string): Promise<VersionInfo>;

  createInstance(input: NewInstance): Promise<Instance>;
  updateInstance(id: string, patch: InstancePatch): Promise<void>;
  /** Remembers that the instance was opened just now. */
  markOpened(id: string): Promise<void>;
  /** Makes a copy under the name from copyName. Its worlds only come along when asked for. */
  duplicateInstance(id: string, worlds: boolean): Promise<Instance>;
  /** Asks first, unless a program calls. Resolves to whether the instance was deleted. */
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
  /** Takes the file to write from a program. Resolves to where the modpack was saved, or to null when cancelled. */
  exportPack(id: string, path?: string): Promise<string | null>;
  /** Shows an exported modpack in its folder. Takes a path that exportPack returned since the app started. */
  showExport(path: string): Promise<void>;

  launch(id: string, target?: { world?: string; server?: string }): Promise<void>;
  stop(id: string): Promise<void>;
  log(id: string): Promise<LogLine[]>;

  worlds(id: string): Promise<WorldList>;
  backupWorld(id: string, world: string): Promise<string>;
  worldDetails(id: string, world: string): Promise<WorldDetails>;
  worldSize(id: string, world: string): Promise<number>;
  /** The chunks saved in each dimension, the most first. Counts the half-made ones at the edges too. */
  worldChunks(id: string, world: string): Promise<DimensionChunks[]>;
  showWorld(id: string, world: string): Promise<void>;
  /** Finds the names that belong to the UUIDs of players in a world. The ones nobody knows are left out. */
  playerNames(id: string, world: string, ids: string[]): Promise<Record<string, string>>;
  screenshots(id: string): Promise<Screenshot[]>;
  openScreenshot(id: string, file: string): Promise<void>;

  content(id: string, kind: ContentKind): Promise<ContentItem[]>;
  checkUpdates(id: string, kind: ContentKind): Promise<ContentItem[]>;
  toggleContent(id: string, kind: ContentKind, file: string, on: boolean): Promise<void>;
  updateContent(id: string, kind: ContentKind, files: string[]): Promise<void>;
  /** Asks first, unless a program calls. Resolves to whether the file was removed. */
  removeContent(id: string, kind: ContentKind, file: string): Promise<boolean>;
  /** Takes the files from a program. Resolves to how many were added. */
  addLocalContent(id: string, kind: ContentKind, paths?: string[]): Promise<number>;

  search(query: SearchQuery): Promise<SearchResult>;
  /** One project, by its id or by the name in its address on Modrinth. */
  project(ref: string): Promise<Project>;
  installProject(project: Project, instanceId?: string): Promise<void>;
  /** Project ids already present in an instance. */
  installedProjects(id: string): Promise<string[]>;

  studioProjects(): Promise<StudioProject[]>;
  /** Makes a project with a mod in it that does nothing yet, but builds and loads. */
  createStudioProject(input: NewStudioProject): Promise<StudioProject>;
  /** Asks first, unless a program calls. Resolves to whether the project was deleted. What it put into the instance stays. */
  deleteStudioProject(id: string): Promise<boolean>;
  openStudioProject(id: string): Promise<void>;
  /** Builds the project and puts the result into its instance. Resolves either way: what went wrong is in the result. */
  buildStudioProject(id: string): Promise<StudioBuild>;
  /**
   * Builds the project, starts its instance and waits for the game to say whether the mod loaded.
   * The game is closed again after that, unless it is to be kept open.
   */
  testStudioProject(id: string, options?: { keep?: boolean; timeout?: number }): Promise<StudioTest>;
  /**
   * Builds the project and its tests, starts a Minecraft server without a window, lets it run the
   * tests in a world of its own and resolves to how each went. The instance's own worlds aren't touched.
   */
  testStudioWorld(id: string, options?: { timeout?: number }): Promise<StudioWorldTest>;

  /** What is known about the player's Anthropic API key, which the AI in Studio works with. */
  studioKey(): Promise<StudioKey>;
  /** Keeps the key, in place of the one before. It is encrypted with the system's keychain where there is one. */
  setStudioKey(key: string): Promise<StudioKey>;
  clearStudioKey(): Promise<void>;
  /** Asks Anthropic whether the key works and can use the model from the settings. It costs nothing. */
  checkStudioKey(): Promise<StudioKeyCheck>;
  /**
   * Sets the AI to work on a project: it writes the mod's files, builds, tries the mod in the game, reads
   * what went wrong and fixes it. Resolves as soon as it has started. How it goes arrives as studioRun events.
   */
  startStudioRun(id: string, prompt: string, options?: StudioRunOptions): Promise<StudioRun>;
  /** Stops the AI on a project, and the game if it is trying the mod just then. What it wrote so far stays. */
  stopStudioRun(id: string): Promise<void>;
  /** The run that is going on for a project, or else its last one. Null when the AI never worked on it. */
  studioRun(id: string): Promise<StudioRun | null>;

  /** The mod's items, blocks, recipes and textures, as its files have them right now. */
  studioVisual(id: string): Promise<StudioVisual>;
  /** A texture's pixels, to edit them. The path is one a StudioTexture gave. */
  studioTexture(id: string, path: string): Promise<StudioPicture>;
  /** Makes one change to the mod's files. Not while the AI works on it. Removing asks first, unless a program calls. */
  changeStudioVisual(id: string, change: StudioChange): Promise<StudioChanged>;
  /** The ids of every item the mod can use in a recipe: the game's and those of the instance's mods. Empty until the instance was got ready once. */
  studioGameItems(id: string): Promise<string[]>;

  runtimes(): Promise<Runtime[]>;
  /** The same list, after looking through this computer for Java. Without force, it only looks when the last time is JAVA_RECHECK ago. */
  findRuntimes(force?: boolean): Promise<Runtime[]>;
  runtimeDetails(id: string): Promise<RuntimeDetails>;
  showRuntime(id: string): Promise<void>;
  /** Takes the Java folder, or the program in it, from a program. */
  addRuntime(path?: string): Promise<Runtime | null>;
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
  'content', 'checkUpdates', 'toggleContent', 'updateContent', 'removeContent', 'addLocalContent',
  'search', 'project', 'installProject', 'installedProjects',
  'studioProjects', 'createStudioProject', 'deleteStudioProject', 'openStudioProject', 'buildStudioProject', 'testStudioProject', 'testStudioWorld',
  'studioKey', 'setStudioKey', 'clearStudioKey', 'checkStudioKey', 'startStudioRun', 'stopStudioRun', 'studioRun',
  'studioVisual', 'studioTexture', 'changeStudioVisual', 'studioGameItems',
  'runtimes', 'findRuntimes', 'runtimeDetails', 'showRuntime', 'addRuntime', 'removeRuntime',
  'startSignIn', 'cancelSignIn', 'switchAccount', 'signOut', 'copyText', 'openExternal',
];
