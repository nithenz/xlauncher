import { mkdtemp, rm } from 'node:fs/promises';
import type { Io } from '../src/cli/commands';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dataDir } from '../src/cli/place';
import { EXIT, run } from '../src/cli/run';
import { Control } from '../src/main/control';
import { API_METHODS, EVENTS, type Instance, type LogLine, type Session, type Settings, type StudioRun, type StudioRunEvent, type StudioStep } from '../src/shared/types';

const instance = (id: string, name: string, more: Partial<Instance> = {}): Instance => ({
  id, name, scene: 'meadow', mc: '1.21.4', loader: 'fabric', ram: 4, java: 'auto', window: 'default', jvmArgs: '', gameArgs: '', created: 1, playtime: 0, ...more,
});
const line = (text: string): LogLine => ({ time: '12:00:00', level: 'INFO', text });

let dir: string;
let control: Control;
let calls: [method: string, ...args: unknown[]][];
/** What the launcher that these tests talk to knows and answers. */
let state: { instances: Instance[]; sessions: Session[]; settings: Partial<Settings>; log: LogLine[] };
let answers: Record<string, (...args: never[]) => unknown>;
let out: string[];
let err: string[];

/** What the next run can do besides talking: start a launcher in the background, or be one. */
let able: Pick<Io, 'start' | 'serve' | 'secret' | 'interrupted'>;
const xlmc = (...argv: string[]) => run(
  [...argv, '--data', dir],
  { out: (text) => out.push(text), err: (text) => err.push(text), env: {}, cwd: resolve('/somewhere/else'), ...able },
  '9.9.9',
);
const session = (instanceId: string, more: Partial<Session>): Session => ({ instanceId, phase: 'launching', title: 'Getting ready', pct: 0, step: '', steps: [], ...more });
const emitSession = (s: Session) => {
  state.sessions = [s];
  control.emit('session', s);
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'xl-xlmc-'));
  able = {};
  calls = [];
  out = [];
  err = [];
  state = {
    instances: [instance('petal-creek-1a2b3c', 'Petal Creek'), instance('moss-000001', 'Moss'), instance('moss-000002', 'Moss')],
    sessions: [],
    settings: { mode: 'default', theme: 'dark', ram: 4, compact: false, starredVersions: [], window: 'default' },
    log: [],
  };
  answers = {
    snapshot: () => ({ instances: state.instances, sessions: state.sessions, settings: state.settings, accounts: [], jobs: [], version: '1.2.3', gameDir: '/games' }),
    deleteInstance: (id: string) => void (state.instances = state.instances.filter((i) => i.id !== id)),
    setSettings: (patch: Partial<Settings>) => void Object.assign(state.settings, patch),
    importPack: () => instance('pack-000001', 'Pack'),
    exportPack: (_id: string, path: string) => path,
    addLocalContent: (_id: string, _kind: string, paths: string[]) => paths.length,
    worlds: () => ({ worlds: [{ id: 'New World', name: 'Home', kind: 'Survival' }], servers: [], quickPlay: true }),
    log: () => state.log,
  };
  control = new Control({
    dir,
    version: '1.2.3',
    window: true,
    methods: API_METHODS,
    events: EVENTS,
    call: async (method, args) => {
      calls.push([method, ...args]);
      return answers[method]?.(...(args as never[]));
    },
  });
  await control.start();
});
afterEach(async () => {
  await control.stop();
  await rm(dir, { recursive: true, force: true });
});

const called = (method: string) => calls.filter(([name]) => name === method).map(([, ...args]) => args);
const json = () => JSON.parse(out.join('\n')) as unknown;

describe('finding the launcher', () => {
  it('looks where Electron keeps the data of each system, and apart for a development build', () => {
    expect(dataDir({}, {}, 'darwin', '/Users/ada')).toBe(join('/Users/ada', 'Library', 'Application Support', 'XLauncher'));
    expect(dataDir({ dev: true }, {}, 'darwin', '/Users/ada')).toBe(join('/Users/ada', 'Library', 'Application Support', 'XLauncher Dev'));
    expect(dataDir({}, { APPDATA: 'C:\\Users\\ada\\AppData\\Roaming' }, 'win32', 'C:\\Users\\ada')).toBe(join('C:\\Users\\ada\\AppData\\Roaming', 'XLauncher'));
    expect(dataDir({}, {}, 'linux', '/home/ada')).toBe(join('/home/ada', '.config', 'XLauncher'));
    expect(dataDir({}, { XDG_CONFIG_HOME: '/cfg' }, 'linux', '/home/ada')).toBe(join('/cfg', 'XLauncher'));
  });

  it('goes where it is told before anywhere else', () => {
    expect(dataDir({ dev: true }, { XLAUNCHER_DATA: '/env' }, 'linux', '/home/ada')).toBe('/env');
    expect(dataDir({ data: '/typed' }, { XLAUNCHER_DATA: '/env' }, 'linux', '/home/ada')).toBe('/typed');
  });

  it('says so when no launcher is running and it may not start one, and where it looked', async () => {
    await control.stop();
    let started = 0;
    able.start = () => void started++;
    expect(await xlmc('instance', 'list', '--no-start')).toBe(EXIT.notRunning);
    expect(err.join('\n')).toContain("XLauncher isn't running");
    expect(err.join('\n')).toContain(dir);
    expect(out).toEqual([]);
    expect(started).toBe(0);
  });
});

describe('without the app', () => {
  /** A launcher that comes up a moment after it was started, as a real one does. */
  const comesUp = (window: boolean) => (folder: string) => {
    expect(folder).toBe(dir);
    control = new Control({
      dir, version: '1.2.3', window, methods: API_METHODS, events: EVENTS,
      call: async (method, args) => {
        calls.push([method, ...args]);
        return answers[method]?.(...(args as never[]));
      },
    });
    setTimeout(() => void control.start(), 120);
  };

  it('starts the launcher in the background, says so, and then does what was asked', async () => {
    await control.stop();
    able.start = comesUp(false);
    expect(await xlmc('instance', 'list', '--json')).toBe(EXIT.done);
    expect(json()).toMatchObject([{ id: 'petal-creek-1a2b3c' }, { id: 'moss-000001' }, { id: 'moss-000002' }]);
    expect(err).toEqual(["XLauncher isn't open, so xlmc runs it in the background, without a window."]);
  });

  it('starts nothing when a launcher is there already, and says in its status which one it is', async () => {
    let started = 0;
    able.start = () => void started++;
    expect(await xlmc('status')).toBe(EXIT.done);
    expect(out.join('\n')).toContain('as the desktop app');
    await control.stop();
    out = [];
    able.start = comesUp(false);
    expect(await xlmc('status')).toBe(EXIT.done);
    expect(out.join('\n')).toContain('in the background, without its window');
    out = [];
    expect(await xlmc('status', '--json')).toBe(EXIT.done);
    expect(json()).toMatchObject({ window: false, instances: 3 });
    expect(started).toBe(0);
    expect(err).toHaveLength(1);
  });

  it('is the launcher itself for "serve", on the folder it was given, and talks to nobody', async () => {
    let served = '';
    able.serve = async (folder) => void (served = folder);
    able.start = () => {
      throw new Error('"serve" starts nothing else.');
    };
    expect(await xlmc('serve')).toBe(EXIT.done);
    expect(served).toBe(dir);
    expect(calls).toEqual([]);
    expect(await xlmc('serve', 'now')).toBe(EXIT.usage);
  });

  it('says where a sign-in is kept when there is no keychain to put it in', async () => {
    await control.stop();
    able.start = comesUp(false);
    answers.startSignIn = () => {
      setTimeout(() => control.emit('signIn', { state: 'done', name: 'mossbyte' }), 20);
      return { code: 'F7K2-9QXD', url: 'https://www.microsoft.com/link', expiresAt: 0 };
    };
    expect(await xlmc('account', 'add')).toBe(EXIT.done);
    expect(err.at(-1)).toBe('Open https://www.microsoft.com/link and enter the code F7K2-9QXD');
    expect(out).toEqual([`Signed in as mossbyte.\nThe sign-in is kept in ${join(dir, 'accounts.json')}, which only you can read. The XLauncher window can use it too.`]);
  });
});

describe('reading a command line', () => {
  it('needs no launcher to show the help or the version', async () => {
    await control.stop();
    expect(await xlmc('--version')).toBe(EXIT.done);
    expect(out).toEqual(['9.9.9']);
    expect(await xlmc()).toBe(EXIT.done);
    expect(await xlmc('instance', 'create', '--help')).toBe(EXIT.done);
    expect(out.join('\n')).toContain('--mc <version>');
  });

  it('turns down what it does not know before it calls anything', async () => {
    expect(await xlmc('instance', 'explode')).toBe(EXIT.usage);
    expect(await xlmc('constructor')).toBe(EXIT.usage);
    expect(await xlmc('stop', 'Petal Creek', '--ram', '8')).toBe(EXIT.usage);
    expect(err.at(-1)).toBe('xlmc: --ram doesn\'t go with "xlmc stop".');
    expect(await xlmc('stop')).toBe(EXIT.usage);
    expect(err.at(-1)).toBe('xlmc: Usage: xlmc stop <instance>');
    expect(await xlmc('instance', 'list', '--frobnicate')).toBe(EXIT.usage);
    expect(calls).toEqual([]);
  });

  it('takes a group by itself, in either form, as its list', async () => {
    for (const typed of [['instances'], ['instance'], ['instance', 'list']]) {
      out = [];
      expect(await xlmc(...typed, '--json')).toBe(EXIT.done);
      expect(json()).toMatchObject([{ id: 'petal-creek-1a2b3c' }, { id: 'moss-000001' }, { id: 'moss-000002' }]);
    }
    expect(await xlmc('worlds', 'Petal Creek')).toBe(EXIT.done);
    expect(called('worlds')).toEqual([['petal-creek-1a2b3c']]);
    out = [];
    expect(await xlmc('settings')).toBe(EXIT.done);
    expect(out[0]).toContain('starredVersions  -');
  });
});

describe('naming an instance', () => {
  it('takes the id, or the name in any case', async () => {
    expect(await xlmc('stop', 'petal-creek-1a2b3c')).toBe(EXIT.done);
    expect(await xlmc('stop', 'PETAL creek')).toBe(EXIT.done);
    expect(out).toEqual(["Petal Creek isn't running.", "Petal Creek isn't running."]);
  });

  it('asks for the id when the name is of more than one', async () => {
    expect(await xlmc('stop', 'Moss')).toBe(EXIT.failed);
    expect(err).toEqual(['xlmc: 2 instances are called Moss. Say which by its id: moss-000001, moss-000002.']);
  });

  it('says so when there is none', async () => {
    expect(await xlmc('stop', 'Nowhere')).toBe(EXIT.failed);
    expect(err[0]).toContain('There is no instance called Nowhere');
  });
});

describe('instance create', () => {
  const made = () => called('createInstance').map(([input]) => input);
  beforeEach(() => {
    answers.versions = () => [{ id: '26.1-snapshot-1', type: 'snapshot' }, { id: '1.21.4', type: 'release' }, { id: '1.20.1', type: 'release' }];
    answers.versionInfo = () => ({ javaMajor: 21, javaInstalled: false, loaders: { vanilla: true, fabric: true, forge: false, neoforge: true }, loadersUnknown: false });
    answers.createInstance = (input: { name: string }) => instance('new-000001', input.name);
  });

  it('wants to know the version, and takes the newest release for "latest"', async () => {
    expect(await xlmc('instance', 'create', 'Cozy')).toBe(EXIT.usage);
    expect(await xlmc('instance', 'create', 'Cozy', '--mc', 'latest')).toBe(EXIT.done);
    expect(made()).toMatchObject([{ name: 'Cozy', mc: '1.21.4', loader: 'vanilla', ram: 4 }]);
    expect(out).toEqual(['Made Cozy (new-000001), Minecraft 1.21.4 Fabric.']);
  });

  it('makes nothing for a version there is not, or a loader that has no build for it', async () => {
    expect(await xlmc('instance', 'create', 'Cozy', '--mc', '1.99')).toBe(EXIT.failed);
    expect(await xlmc('instance', 'create', 'Cozy', '--mc', '1.21.4', '--loader', 'forge')).toBe(EXIT.failed);
    expect(err.at(-1)).toBe('xlmc: Forge has no build for Minecraft 1.21.4.');
    expect(await xlmc('instance', 'create', 'Cozy', '--mc', '1.21.4', '--loader', 'quilt')).toBe(EXIT.usage);
    expect(await xlmc('instance', 'create', 'Cozy', '--mc', '1.21.4', '--ram', 'lots')).toBe(EXIT.usage);
    expect(made()).toEqual([]);
  });

  it('gives the same name the same picture, unless one is named', async () => {
    await xlmc('instance', 'create', 'Cozy', '--mc', '1.21.4', '--loader', 'Fabric', '--ram', '8');
    await xlmc('instance', 'create', 'Cozy', '--mc', '1.20.1');
    await xlmc('instance', 'create', 'Cozy', '--mc', '1.20.1', '--scene', 'nether');
    const [first, second, third] = made() as { scene: string; loader: string; ram: number }[];
    expect(first).toMatchObject({ loader: 'fabric', ram: 8 });
    expect(second!.scene).toBe(first!.scene);
    expect(third!.scene).toBe('nether');
  });

  it('takes a named version as it is when the list of versions can not be read', async () => {
    answers.versions = () => {
      throw new Error("Couldn't reach piston-meta.mojang.com.");
    };
    expect(await xlmc('instance', 'create', 'Cozy', '--mc', '1.21.4')).toBe(EXIT.done);
    expect(made()).toMatchObject([{ mc: '1.21.4' }]);
    expect(err.join('\n')).toContain("Couldn't check that there is a Minecraft 1.21.4");
    expect(await xlmc('instance', 'create', 'Cozy', '--mc', 'latest')).toBe(EXIT.failed);
    expect(made()).toHaveLength(1);
  });
});

describe('studio', () => {
  const project = { id: 'ruby-mod-1a2b3c', name: 'Ruby Mod', kind: 'mod', modId: 'ruby_mod', instanceId: 'petal-creek-1a2b3c', created: 1, folder: '/games/studio/ruby-mod-1a2b3c' };
  const mistake = { file: 'src/main/java/studio/ruby_mod/RubyMod.java', line: 13, error: true, text: 'The method shout(String) is undefined for the type Logger' };
  beforeEach(() => {
    answers.studioProjects = () => [project];
    answers.createStudioProject = (input: { name: string }) => ({ ...project, name: input.name });
    answers.buildStudioProject = () => ({ ok: true, problems: [], file: 'ruby_mod-studio.jar', seconds: 2.1 });
  });

  it('starts a mod for the instance that was named, and says where its files are', async () => {
    expect(await xlmc('studio', 'new', 'Ruby Mod')).toBe(EXIT.usage);
    expect(err.at(-1)).toBe('xlmc: Say which instance it is for with --instance.');
    expect(await xlmc('studio', 'new', 'Ruby Mod', '--instance', 'Nowhere')).toBe(EXIT.failed);
    expect(called('createStudioProject')).toEqual([]);
    expect(await xlmc('studio', 'new', 'Ruby Mod', '--instance', 'petal creek')).toBe(EXIT.done);
    expect(called('createStudioProject')).toEqual([[{ name: 'Ruby Mod', instanceId: 'petal-creek-1a2b3c' }]]);
    expect(out).toEqual(['Started Ruby Mod (ruby-mod-1a2b3c) for Petal Creek.\nIts files are in /games/studio/ruby-mod-1a2b3c']);
  });

  it('lists the projects with the instance each is for, by name or as its list', async () => {
    for (const typed of [['studio'], ['studio', 'list']]) {
      out = [];
      expect(await xlmc(...typed)).toBe(EXIT.done);
      expect(out.join('\n')).toMatch(/ruby-mod-1a2b3c\s+Ruby Mod\s+Petal Creek/);
    }
    out = [];
    expect(await xlmc('studio', 'show', 'ruby mod', '--json')).toBe(EXIT.done);
    expect(json()).toMatchObject({ id: 'ruby-mod-1a2b3c', instance: 'Petal Creek', mc: '1.21.4', folder: '/games/studio/ruby-mod-1a2b3c' });
    answers.studioProjects = () => [];
    out = [];
    expect(await xlmc('studio', 'list')).toBe(EXIT.done);
    expect(out).toEqual(['Nothing is being made yet. "xlmc studio new" starts a mod.']);
  });

  it('builds, and ends as a failure with the mistakes when there are some', async () => {
    expect(await xlmc('studio', 'build', 'Ruby Mod')).toBe(EXIT.done);
    expect(called('buildStudioProject')).toEqual([['ruby-mod-1a2b3c']]);
    expect(out).toEqual(['Built Ruby Mod in 2.1 s and put ruby_mod-studio.jar into its instance.']);
    answers.buildStudioProject = () => ({ ok: false, problems: [mistake], seconds: 1 });
    out = [];
    expect(await xlmc('studio', 'build', 'ruby-mod-1a2b3c')).toBe(EXIT.failed);
    expect(out).toEqual(["src/main/java/studio/ruby_mod/RubyMod.java:13: error: The method shout(String) is undefined for the type Logger\nRuby Mod didn't build: 1 mistake."]);
    out = [];
    expect(await xlmc('studio', 'build', 'Ruby Mod', '--json')).toBe(EXIT.failed);
    expect(json()).toMatchObject({ project: 'ruby-mod-1a2b3c', ok: false, problems: [mistake] });
  });

  it('tries a mod in the game and says how that went, with what the game said', async () => {
    const build = { ok: true, problems: [], file: 'ruby_mod-studio.jar', seconds: 2.1 };
    answers.testStudioProject = () => {
      emitSession(session('petal-creek-1a2b3c', { title: 'Getting libraries' }));
      emitSession(session('moss-000001', { title: 'Something else' }));
      return { build, outcome: 'loaded', log: [] };
    };
    expect(await xlmc('studio', 'test', 'Ruby Mod', '--keep', '--timeout', '60')).toBe(EXIT.done);
    expect(called('testStudioProject')).toEqual([['ruby-mod-1a2b3c', { keep: true, timeout: 60 }]]);
    expect(out).toEqual(['Ruby Mod loaded: the game got to its title screen with the mod in it.']);
    expect(err).toEqual(['Building Ruby Mod', 'Getting libraries']);

    answers.testStudioProject = () => ({ build, outcome: 'crashed', log: [{ time: '12:00:00', level: 'ERROR', text: 'java.lang.IllegalStateException: no rubies' }] });
    out = [];
    expect(await xlmc('studio', 'test', 'Ruby Mod')).toBe(EXIT.failed);
    expect(out).toEqual(['The game crashed with Ruby Mod in it.\n12:00:00 ERROR java.lang.IllegalStateException: no rubies']);

    answers.testStudioProject = () => ({ build: { ok: false, problems: [mistake], seconds: 1 }, log: [] });
    out = [];
    expect(await xlmc('studio', 'test', 'Ruby Mod')).toBe(EXIT.failed);
    expect(out[0]).toContain("Ruby Mod didn't build: 1 mistake.");
    expect(await xlmc('studio', 'test', 'Ruby Mod', '--timeout', 'soon')).toBe(EXIT.usage);
  });

  it('deletes nothing without --yes', async () => {
    answers.deleteStudioProject = () => true;
    expect(await xlmc('studio', 'delete', 'Ruby Mod')).toBe(EXIT.usage);
    expect(called('deleteStudioProject')).toEqual([]);
    expect(await xlmc('studio', 'delete', 'Ruby Mod', '--yes')).toBe(EXIT.done);
    expect(called('deleteStudioProject')).toEqual([['ruby-mod-1a2b3c']]);
    expect(out).toEqual(['Deleted Ruby Mod.']);
  });
});

describe('the AI in studio', () => {
  const project = { id: 'ruby-mod-1a2b3c', name: 'Ruby Mod', kind: 'mod', modId: 'ruby_mod', instanceId: 'petal-creek-1a2b3c', created: 1, folder: '/games/studio/ruby-mod-1a2b3c' };
  const KEY = 'sk-ant-api03-not-a-real-key-0123456789abcd';
  const running: StudioRun = {
    id: 'run-1', projectId: project.id, prompt: 'Add a ruby item.', model: 'claude-opus-5-6', state: 'running', started: 1_000, steps: [], answer: '',
    usage: { turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const step = (id: string, tool: StudioStep['tool'], title: string, state: StudioStep['state'], result?: string): StudioStep => ({ id, tool, title, state, result, started: 1_000 });
  const steps = [
    step('s1', 'write_file', 'Writing src/main/java/studio/ruby_mod/Ruby.java', 'done', '12 lines'),
    step('s2', 'note', 'The item needs a model too.', 'done'),
    step('s3', 'build', 'Building the mod', 'failed', '1 mistake'),
    step('s4', 'test_in_game', 'Trying the mod in the game', 'done', 'The mod loaded'),
  ];
  const done: StudioRun = {
    ...running, state: 'done', ended: 64_000, steps, answer: 'There is a ruby now. Find it in the Ingredients tab.',
    usage: { turns: 6, input: 1200, output: 3400, cacheRead: 50_000, cacheWrite: 800 },
  };
  /** How a run reaches whoever listens: every step as it starts and as it ends, then the last word. */
  const happens = (last: StudioRun, other = false) => {
    const tell = (event: object, runId = last.id) => control.emit('studioRun', { runId, projectId: project.id, ...event } as StudioRunEvent);
    // Another run's events, and another project's, aren't this command's to print.
    if (other) tell({ type: 'step', step: step('s9', 'build', 'Building something else', 'running') }, 'run-0');
    control.emit('studioRun', { runId: last.id, projectId: 'another-project', type: 'run', run: { ...last, state: 'failed' } });
    tell({ type: 'run', run: running });
    for (const each of last.steps) {
      if (each.tool !== 'note') tell({ type: 'step', step: { ...each, state: 'running', result: undefined } });
      tell({ type: 'step', step: each });
    }
    tell({ type: 'text', text: last.answer });
    tell({ type: 'usage', usage: last.usage });
    tell({ type: 'run', run: last });
  };
  beforeEach(() => {
    answers.studioProjects = () => [project];
  });

  it('takes the key without showing it or having it in the command, and never prints it', async () => {
    answers.studioKey = () => ({ set: false });
    expect(await xlmc('studio', 'key')).toBe(EXIT.done);
    expect(out).toEqual(['There is no Anthropic API key yet. "xlmc studio key set" adds one.']);

    out = [];
    expect(await xlmc('studio', 'key', 'set')).toBe(EXIT.failed);
    expect(err.at(-1)).toContain("can't ask for a key");
    expect(await xlmc('studio', 'key', 'set', KEY)).toBe(EXIT.usage);
    const asked: string[] = [];
    able.secret = async (question) => (asked.push(question), '');
    expect(await xlmc('studio', 'key', 'set')).toBe(EXIT.usage);
    expect(called('setStudioKey')).toEqual([]);

    able.secret = async (question) => (asked.push(question), KEY);
    answers.setStudioKey = () => ({ set: true, hint: '…abcd', kept: 'file' });
    expect(await xlmc('studio', 'key', 'set')).toBe(EXIT.done);
    expect(asked).toEqual(['Anthropic API key: ', 'Anthropic API key: ']);
    expect(called('setStudioKey')).toEqual([[KEY]]);
    expect(out).toEqual(['There is a key, ending in …abcd. It is kept in a file that only you can read.']);
    expect([...out, ...err].join('\n')).not.toContain(KEY);

    out = [];
    answers.studioKey = () => ({ set: true, hint: '…abcd', kept: 'keychain' });
    expect(await xlmc('studio', 'key', '--json')).toBe(EXIT.done);
    expect(json()).toEqual({ set: true, hint: '…abcd', kept: 'keychain' });
  });

  it('asks Anthropic whether the key works, and removes it', async () => {
    answers.checkStudioKey = () => ({ ok: true, model: 'claude-opus-5-6' });
    expect(await xlmc('studio', 'key', 'check')).toBe(EXIT.done);
    expect(out).toEqual(['The key works, and claude-opus-5-6 is there.']);
    out = [];
    answers.checkStudioKey = () => ({ ok: false, model: 'claude-opus-5-6', problem: "Anthropic didn't accept the API key." });
    expect(await xlmc('studio', 'key', 'check')).toBe(EXIT.failed);
    expect(out).toEqual(["Anthropic didn't accept the API key."]);
    out = [];
    expect(await xlmc('studio', 'key', 'remove')).toBe(EXIT.done);
    expect(called('clearStudioKey')).toEqual([[]]);
    expect(out).toEqual(['The key is gone from this computer.']);
  });

  it('has the AI make something, says what it is doing, and ends with what it said', async () => {
    answers.startStudioRun = () => {
      // The first of it is on its way before the answer to "start" is.
      happens(done, true);
      return running;
    };
    expect(await xlmc('studio', 'ask', 'ruby mod', 'Add', 'a ruby', 'item.', '--effort', 'HIGH', '--model', 'claude-sonnet-5-6')).toBe(EXIT.done);
    expect(called('startStudioRun')).toEqual([['ruby-mod-1a2b3c', 'Add a ruby item.', { model: 'claude-sonnet-5-6', effort: 'high' }]]);
    expect(err).toEqual([
      'claude-opus-5-6 is working on Ruby Mod. Ctrl+C stops it.',
      'Writing src/main/java/studio/ruby_mod/Ruby.java',
      '· The item needs a model too.',
      'Building the mod',
      '  1 mistake',
      'Trying the mod in the game',
      '  The mod loaded',
    ]);
    expect(out).toEqual([[
      'There is a ruby now. Find it in the Ingredients tab.',
      '',
      'Done. claude-opus-5-6, 63 s. The model was asked 6 times: 52,000 tokens in, 50,000 of them from the cache, and 3,400 out.',
    ].join('\n')]);

    out = [];
    answers.startStudioRun = () => (setTimeout(() => happens(done), 20), running);
    expect(await xlmc('studio', 'ask', 'Ruby Mod', 'Add a ruby item.', '--json')).toBe(EXIT.done);
    expect(json()).toEqual(done);
    expect(called('startStudioRun').at(-1)).toEqual(['ruby-mod-1a2b3c', 'Add a ruby item.', {}]);
  });

  it('ends as failed when the AI did not get there, and says why', async () => {
    const failed: StudioRun = { ...done, state: 'failed', answer: '', error: 'This API key has reached its limit for now. Wait a minute, then ask again.' };
    answers.startStudioRun = () => (setTimeout(() => happens(failed), 20), running);
    expect(await xlmc('studio', 'ask', 'Ruby Mod', 'Add a ruby item.')).toBe(EXIT.failed);
    expect(out[0]!.split('\n')).toEqual([
      'This API key has reached its limit for now. Wait a minute, then ask again.',
      expect.stringContaining("It didn't work out. claude-opus-5-6"),
    ]);

    answers.startStudioRun = () => {
      throw new Error('Studio needs an Anthropic API key before the AI can work. Add one first.');
    };
    expect(await xlmc('studio', 'ask', 'Ruby Mod', 'Add a ruby item.')).toBe(EXIT.failed);
    expect(err.at(-1)).toBe('xlmc: Studio needs an Anthropic API key before the AI can work. Add one first.');
    expect(await xlmc('studio', 'ask', 'Ruby Mod')).toBe(EXIT.usage);
    expect(await xlmc('studio', 'ask', 'Ruby Mod', 'Add a ruby.', '--effort', 'enormous')).toBe(EXIT.usage);
    expect(await xlmc('studio', 'ask', 'No Such Mod', 'Add a ruby.')).toBe(EXIT.failed);
  });

  it('stops the AI on Ctrl+C, and waits to hear that it stopped', async () => {
    const stopped: StudioRun = { ...running, state: 'stopped', ended: 9_000, error: 'Stopped before it was done. What was made so far is in the project.' };
    let press = () => {};
    let off = 0;
    able.interrupted = (listener) => ((press = listener), () => void off++);
    answers.startStudioRun = () => (setTimeout(() => press(), 20), running);
    answers.stopStudioRun = () => void setTimeout(() => happens(stopped), 20);
    expect(await xlmc('studio', 'ask', 'Ruby Mod', 'Add a ruby item.')).toBe(EXIT.failed);
    expect(called('stopStudioRun')).toEqual([['ruby-mod-1a2b3c']]);
    expect(err).toContain('Stopping it.');
    expect(out[0]).toContain('Stopped before it was done.');
    expect(out[0]).toContain('It was stopped.');
    expect(off).toBe(1);
  });

  it('comes back at once when asked to, and shows later how it went', async () => {
    answers.startStudioRun = () => running;
    expect(await xlmc('studio', 'ask', 'Ruby Mod', 'Add a ruby item.', '--no-wait')).toBe(EXIT.done);
    expect(out).toEqual(['claude-opus-5-6 started on it. "xlmc studio answer" shows how it is getting on.']);
    expect(err).toEqual([]);

    out = [];
    answers.studioRun = () => done;
    expect(await xlmc('studio', 'answer', 'Ruby Mod')).toBe(EXIT.done);
    expect(out[0]!.split('\n')).toEqual([
      expect.stringMatching(/^Asked \d{4}-\d\d-\d\d \d\d:\d\d: Add a ruby item\.$/),
      'Writing src/main/java/studio/ruby_mod/Ruby.java',
      '· The item needs a model too.',
      'Building the mod',
      '  1 mistake',
      'Trying the mod in the game',
      '  The mod loaded',
      '',
      'There is a ruby now. Find it in the Ingredients tab.',
      '',
      expect.stringContaining('Done. claude-opus-5-6, 63 s.'),
    ]);
    out = [];
    expect(await xlmc('studio', 'answer', 'Ruby Mod', '--json')).toBe(EXIT.done);
    expect(json()).toEqual({ name: 'Ruby Mod', run: done });

    out = [];
    answers.studioRun = () => null;
    expect(await xlmc('studio', 'answer', 'Ruby Mod')).toBe(EXIT.done);
    expect(out).toEqual(['The AI hasn\'t been asked for anything in Ruby Mod yet. "xlmc studio ask" does that.']);
  });

  it('stops the AI that is working on a project, when one is', async () => {
    answers.studioRun = () => done;
    expect(await xlmc('studio', 'stop', 'Ruby Mod')).toBe(EXIT.done);
    expect(called('stopStudioRun')).toEqual([]);
    expect(out).toEqual(["The AI isn't working on Ruby Mod."]);
    out = [];
    answers.studioRun = () => running;
    expect(await xlmc('studio', 'stop', 'Ruby Mod')).toBe(EXIT.done);
    expect(called('stopStudioRun')).toEqual([['ruby-mod-1a2b3c']]);
    expect(out).toEqual(['Stopped the AI that was working on Ruby Mod.']);
  });

  it('is in the help, three words and all', async () => {
    expect(await xlmc('--help')).toBe(EXIT.done);
    for (const line of ['studio key ', 'studio key set', 'studio key check', 'studio key remove', 'studio ask <project> <request>...', 'studio answer <project>', 'studio stop <project>']) {
      expect(out[0]).toContain(`  ${line}`);
    }
    out = [];
    expect(await xlmc('studio', 'key', 'set', '--help')).toBe(EXIT.done);
    expect(out[0]).toContain('Usage: xlmc studio key set');
    expect(out[0]).toContain("stays out of the shell's history");
    expect(called('setStudioKey')).toEqual([]);
  });
});

describe('what can not be undone', () => {
  it('is left alone without --yes', async () => {
    expect(await xlmc('instance', 'delete', 'Petal Creek')).toBe(EXIT.usage);
    expect(err[0]).toContain('Add --yes to go ahead.');
    expect(called('deleteInstance')).toEqual([]);
  });

  it('is done with it', async () => {
    expect(await xlmc('instance', 'delete', 'Petal Creek', '--yes', '--json')).toBe(EXIT.done);
    expect(called('deleteInstance')).toEqual([['petal-creek-1a2b3c']]);
    expect(json()).toEqual({ deleted: 'petal-creek-1a2b3c', name: 'Petal Creek' });
  });
});

describe('paths', () => {
  it('are made full from where xlmc was started, because the launcher is somewhere else', async () => {
    await xlmc('pack', 'import', 'packs/cozy.mrpack');
    await xlmc('pack', 'export', 'Petal Creek', '../out.mrpack');
    await xlmc('content', 'add', 'Petal Creek', 'a.jar', '/abs/b.jar');
    expect(called('importPack')).toEqual([[resolve('/somewhere/else/packs/cozy.mrpack')]]);
    expect(called('exportPack')).toEqual([['petal-creek-1a2b3c', resolve('/somewhere/out.mrpack')]]);
    expect(called('addLocalContent')).toEqual([['petal-creek-1a2b3c', 'mod', [resolve('/somewhere/else/a.jar'), resolve('/abs/b.jar')]]]);
  });

  it('of .zip files need to be told what they are', async () => {
    expect(await xlmc('content', 'add', 'Petal Creek', 'pack.zip')).toBe(EXIT.usage);
    expect(await xlmc('content', 'add', 'Petal Creek', 'pack.zip', '--kind', 'shader')).toBe(EXIT.done);
    expect(called('addLocalContent')).toEqual([['petal-creek-1a2b3c', 'shader', [resolve('/somewhere/else/pack.zip')]]]);
  });
});

describe('an install', () => {
  it('says how far along it is at each quarter, and only for what was asked for', async () => {
    answers.project = (ref: string) => ({ id: 'P1', slug: ref, title: 'Cozy Pack', type: 'modpack' });
    answers.installProject = async () => {
      const job = { id: 'j1', title: 'Cozy Pack', projectId: 'P1', state: 'running' };
      for (const pct of [0, 10, 26, 30, 55, 80, 99]) control.emit('job', { ...job, pct });
      control.emit('job', { id: 'j2', title: 'Something else', projectId: 'P2', state: 'running', pct: 60 });
      control.emit('job', { ...job, pct: 100, state: 'done' });
      state.instances = [instance('cozy-000001', 'Cozy Pack', { pack: { projectId: 'P1', versionId: 'v', title: 'Cozy Pack' } }), ...state.instances];
    };
    expect(await xlmc('pack', 'install', 'cozy-pack', '--json')).toBe(EXIT.done);
    expect(err).toEqual(['Cozy Pack: 25%', 'Cozy Pack: 50%', 'Cozy Pack: 75%']);
    expect(json()).toMatchObject({ id: 'cozy-000001' });
  });

  it('of a mod does not take a modpack, and the other way round', async () => {
    answers.project = (ref: string) => ({ id: 'P1', slug: ref, title: 'Cozy Pack', type: ref === 'sodium' ? 'mod' : 'modpack' });
    expect(await xlmc('content', 'install', 'Petal Creek', 'cozy-pack')).toBe(EXIT.failed);
    expect(await xlmc('pack', 'install', 'sodium')).toBe(EXIT.failed);
    expect(called('installProject')).toEqual([]);
    expect(await xlmc('content', 'install', 'Petal Creek', 'sodium')).toBe(EXIT.done);
    expect(called('installProject')).toMatchObject([[{ id: 'P1', type: 'mod' }, 'petal-creek-1a2b3c']]);
  });
});

describe('settings', () => {
  it('are read from what was typed by the kind of value they have', async () => {
    expect(await xlmc('settings', 'set', 'compact', 'on')).toBe(EXIT.done);
    expect(await xlmc('settings', 'set', 'ram', '8')).toBe(EXIT.done);
    expect(await xlmc('settings', 'set', 'starredVersions', '1.21.4, 1.8.9')).toBe(EXIT.done);
    expect(await xlmc('settings', 'set', 'mode', 'advanced')).toBe(EXIT.done);
    expect(called('setSettings')).toEqual([[{ compact: true }], [{ ram: 8 }], [{ starredVersions: ['1.21.4', '1.8.9'] }], [{ mode: 'advanced' }]]);
  });

  it('are not sent when the window could not show them', async () => {
    expect(await xlmc('settings', 'set', 'theme', 'purple')).toBe(EXIT.usage);
    expect(err.at(-1)).toBe('xlmc: theme is one of system, light, dark.');
    expect(await xlmc('settings', 'set', 'compact', 'maybe')).toBe(EXIT.usage);
    expect(await xlmc('settings', 'set', 'ram', '900')).toBe(EXIT.usage);
    expect(await xlmc('settings', 'set', 'window', '10x10')).toBe(EXIT.usage);
    expect(await xlmc('settings', 'set', 'toString', 'x')).toBe(EXIT.usage);
    expect(called('setSettings')).toEqual([]);
  });
});

describe('call', () => {
  it('reads each argument as JSON, and as plain text where it is not', async () => {
    answers.instanceSize = () => 1024;
    expect(await xlmc('call', 'instanceSize', 'petal-creek-1a2b3c')).toBe(EXIT.done);
    expect(out).toEqual(['1024']);
    await xlmc('call', 'setSettings', '{"compact":true}');
    await xlmc('call', 'duplicateInstance', 'moss-000001', 'true');
    await xlmc('call', 'markOpened', '"123"');
    expect(calls.slice(1)).toEqual([['setSettings', { compact: true }], ['duplicateInstance', 'moss-000001', true], ['markOpened', '123']]);
  });

  it('passes on what the launcher says is wrong', async () => {
    expect(await xlmc('call', 'frobnicate')).toBe(EXIT.failed);
    expect(err).toEqual(['xlmc: There is no method called frobnicate.']);
    answers.launch = () => {
      throw new Error('Moss is still being installed.');
    };
    expect(await xlmc('launch', 'moss-000001')).toBe(EXIT.failed);
    expect(err.at(-1)).toBe('xlmc: Moss is still being installed.');
  });
});

describe('launch', () => {
  it('reports the steps as they come and ends when the game is up', async () => {
    answers.launch = async (id: string) => {
      emitSession(session(id, { title: 'Downloading libraries', pct: 10 }));
      emitSession(session(id, { title: 'Downloading libraries', pct: 60 }));
      emitSession(session(id, { title: 'Starting the game', pct: 99 }));
      emitSession(session(id, { phase: 'running', pct: 100, demo: true }));
    };
    expect(await xlmc('launch', 'Petal Creek')).toBe(EXIT.done);
    expect(err).toEqual(['Downloading libraries', 'Starting the game']);
    expect(out).toEqual(['Petal Creek is running as a demo, because nobody is signed in.']);
    expect(called('launch')).toEqual([['petal-creek-1a2b3c']]);
  });

  it('fails when the launch does, with the reason', async () => {
    answers.launch = async (id: string) => emitSession(session(id, { phase: 'ended', exitCode: null, error: "Couldn't reach piston-meta.mojang.com." }));
    expect(await xlmc('launch', 'Petal Creek', '--json')).toBe(EXIT.failed);
    expect(json()).toMatchObject({ instance: 'petal-creek-1a2b3c', phase: 'ended', error: "Couldn't reach piston-meta.mojang.com." });
  });

  it('knows about a game that was running already, which sends nothing new', async () => {
    state.sessions = [session('petal-creek-1a2b3c', { phase: 'running' })];
    expect(await xlmc('launch', 'Petal Creek')).toBe(EXIT.done);
    expect(out).toEqual(['Petal Creek is running.']);
  });

  it('stays until the game has closed when asked to wait', async () => {
    answers.launch = async (id: string) => {
      emitSession(session(id, { phase: 'running' }));
      setTimeout(() => emitSession(session(id, { phase: 'ended', exitCode: 1, error: 'Minecraft closed with exit code 1.' })), 50);
    };
    expect(await xlmc('launch', 'Petal Creek', '--wait', '--json')).toBe(EXIT.failed);
    expect(json()).toMatchObject({ phase: 'ended', exitCode: 1 });
  });

  it('opens a world by its name, under the name of its folder', async () => {
    answers.launch = async (id: string) => emitSession(session(id, { phase: 'running' }));
    expect(await xlmc('launch', 'Petal Creek', '--world', 'home')).toBe(EXIT.done);
    expect(called('launch')).toEqual([['petal-creek-1a2b3c', { world: 'New World' }]]);
    expect(await xlmc('launch', 'Petal Creek', '--world', 'Home', '--server', 'mc.example.org')).toBe(EXIT.usage);
  });
});

describe('logs', () => {
  it('prints the lines there are, the serious ones alone when asked', async () => {
    state.log = [line('Loading'), { time: '12:00:01', level: 'ERROR', text: 'Broke' }];
    expect(await xlmc('logs', 'Petal Creek')).toBe(EXIT.done);
    expect(out).toEqual(['12:00:00 INFO  Loading\n12:00:01 ERROR Broke']);
    out = [];
    await xlmc('logs', 'Petal Creek', '--level', 'warn', '--json');
    expect(json()).toEqual([{ time: '12:00:01', level: 'ERROR', text: 'Broke' }]);
  });

  it('follows a running game to its end, printing every line once', async () => {
    const id = 'petal-creek-1a2b3c';
    state.sessions = [session(id, { phase: 'running' })];
    state.log = [line('one'), line('two')];
    answers.log = () => {
      // "two" was kept just before this answer and is sent on just after it, with "three".
      setTimeout(() => control.emit('log', { instanceId: id, lines: [line('two'), line('three')] }), 10);
      setTimeout(() => control.emit('log', { instanceId: 'moss-000001', lines: [line('from another game')] }), 20);
      setTimeout(() => emitSession(session(id, { phase: 'ended', exitCode: 0 })), 30);
      setTimeout(() => control.emit('log', { instanceId: id, lines: [line('Game closed, exit code 0')] }), 60);
      return state.log;
    };
    expect(await xlmc('logs', 'Petal Creek', '--follow')).toBe(EXIT.done);
    expect(out).toEqual(['12:00:00 INFO  one', '12:00:00 INFO  two', '12:00:00 INFO  three', '12:00:00 INFO  Game closed, exit code 0']);
  });

  it('does not wait for a game that is not running', async () => {
    state.log = [line('from last time')];
    expect(await xlmc('logs', 'Petal Creek', '-f')).toBe(EXIT.done);
    expect(out).toEqual(['12:00:00 INFO  from last time']);
  });

  it('prints nothing at all when there is no log', async () => {
    expect(await xlmc('logs', 'Petal Creek')).toBe(EXIT.done);
    expect(out).toEqual([]);
    expect(await xlmc('logs', 'Petal Creek', '--json')).toBe(EXIT.done);
    expect(out).toEqual(['[]']);
  });
});
