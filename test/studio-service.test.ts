import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Prepared } from '../src/main/core/launch';

/** What a launch would have downloaded. Here it is a stand-in game, built in the test. */
const game = vi.hoisted(() => ({ prepared: undefined as unknown, fails: '', asked: 0, thenJava: '', thenWaits: false }));
vi.mock('../src/main/core/launch', async (original) => ({
  ...(await original<typeof import('../src/main/core/launch')>()),
  prepare: vi.fn(async (_instance: unknown, _dir: unknown, options: { signal: AbortSignal; onProgress(p: object): void }) => {
    options.onProgress({ title: 'Getting ready', pct: 50, step: 'client', steps: [] });
    if (game.fails) throw new Error(game.fails);
    // A build asks first, and the launch after it asks again.
    const launch = ++game.asked > 1;
    // Getting ready for the launch then takes until someone cancels it.
    if (launch && game.thenWaits) await new Promise((_, fail) => options.signal.addEventListener('abort', () => fail(options.signal.reason as Error)));
    return launch && game.thenJava ? { ...(game.prepared as object), java: game.thenJava } : game.prepared;
  }),
}));

const { exists } = await import('../src/main/core/files');
const { gameDir } = await import('../src/main/core/instances');
const { host } = await import('../src/main/core/platform');
const { Service } = await import('../src/main/service');
const { bringCompiler, kit, standIns } = await import('./studio-kit');
type Outside = import('../src/main/service').Outside;
type Events = import('../src/shared/types').Events;

const java = await kit();
const made = java && (await standIns(java));
const setup = { name: 'Petal Creek', scene: 'cherry', mc: '26.1', loader: 'fabric', ram: 1 } as const;
let data: string;
let service: InstanceType<typeof Service>;
let events: { [K in keyof Events]?: Events[K][] };
let asks: string[];
let opened: string[];

const around = (): Outside => ({
  dir: data,
  version: '0.0.0',
  clientId: '',
  vault: { available: () => false, lock: (text) => text, unlock: (text) => text },
  describe: async () => ({ label: '0.0.0', about: [] }),
  drawFace: async () => undefined,
  emit: (name, payload) => void ((events[name] ??= []) as unknown[]).push(payload),
  settingsChanged: () => {},
  activityChanged: () => {},
  person: { names: false, ask: async (text) => (asks.push(text), false), pick: async () => [], save: async () => undefined },
  open: async (path) => void opened.push(path),
  reveal: async () => {},
  browse: async () => {},
  copy: async () => {},
});

beforeEach(async () => {
  data = await mkdtemp(join(tmpdir(), 'xl studio service-'));
  events = {};
  asks = [];
  opened = [];
  Object.assign(game, { fails: '', asked: 0, thenJava: '', thenWaits: false });
  service = new Service(around());
  await service.start();
  await bringCompiler();
  if (!java || !made) return;
  game.prepared = {
    version: { id: '26.1', mainClass: 'game.Main', libraries: [] },
    target: host,
    java: java.java,
    javaMajor: java.major,
    loaderVersion: '0.18.4',
    classpath: [made.api, made.game],
    nativesDir: join(data, 'natives'),
    assetsDir: join(data, 'assets'),
  } satisfies Prepared;
});
afterAll(async () => void (made && (await rm(made.dir, { recursive: true, force: true }))));
afterEach(async () => {
  for (const session of (await service.program.snapshot()).sessions) await service.program.stop(session.instanceId);
  await vi.waitFor(async () => expect((await service.program.snapshot()).sessions.every((s) => s.phase === 'ended')).toBe(true), { timeout: 15_000 });
  await service.dispose();
  await rm(data, { recursive: true, force: true });
});

const mainFile = (folder: string) => join(folder, 'src/main/java/studio/ruby_mod/RubyMod.java');
const change = async (folder: string, from: string, to: string) => writeFile(mainFile(folder), (await readFile(mainFile(folder), 'utf8')).replace(from, to));

describe('projects', () => {
  it('are made for an instance that Studio can build for, and everyone is told', async () => {
    const old = await service.program.createInstance({ ...setup, mc: '1.21.4' });
    await expect(service.program.createStudioProject({ name: 'Ruby Mod', instanceId: old.id })).rejects.toThrow('26.1 and newer');
    await expect(service.program.createStudioProject({ name: 'Ruby Mod', instanceId: 'gone' })).rejects.toThrow();
    await expect(service.program.createStudioProject(undefined as never)).rejects.toThrow();
    expect(await service.program.studioProjects()).toEqual([]);

    const instance = await service.program.createInstance(setup);
    const project = await service.program.createStudioProject({ name: 'Ruby Mod', instanceId: instance.id });
    expect(project).toMatchObject({ modId: 'ruby_mod', instanceId: instance.id, folder: join(data, 'game', 'studio', project.id) });
    expect(await service.program.studioProjects()).toEqual([project]);
    await vi.waitFor(() => expect(events.studio?.at(-1)).toEqual([project]));
    await service.program.openStudioProject(project.id);
    expect(opened).toEqual([project.folder]);
  });

  it('are deleted by a program at once, and by the window only after it asked', async () => {
    const instance = await service.program.createInstance(setup);
    const project = await service.program.createStudioProject({ name: 'Ruby Mod', instanceId: instance.id });
    expect(await service.api.deleteStudioProject(project.id)).toBe(false);
    expect(asks).toEqual(['Delete Ruby Mod?']);
    expect(await exists(project.folder)).toBe(true);
    expect(await service.program.deleteStudioProject(project.id)).toBe(true);
    expect(await exists(project.folder)).toBe(false);
    await vi.waitFor(() => expect(events.studio?.at(-1)).toEqual([]));
    await expect(service.program.buildStudioProject(project.id)).rejects.toThrow('no longer exists');
  });
});

describe('building', () => {
  it('compiles against what the instance runs, puts the mod into it and reports on the way', async (context) => {
    if (!java) return context.skip();
    const instance = await service.program.createInstance(setup);
    const mods = join(gameDir(instance.id), 'mods');
    await mkdir(mods, { recursive: true });
    await writeFile(join(mods, 'notes.txt'), 'not a mod');
    const project = await service.program.createStudioProject({ name: 'Ruby Mod', instanceId: instance.id });

    const build = await service.program.buildStudioProject(project.id);
    expect(build).toMatchObject({ ok: true, problems: [], file: 'ruby_mod-studio.jar' });
    expect((await readdir(mods)).sort()).toEqual(['notes.txt', 'ruby_mod-studio.jar']);
    expect((await service.program.studioProjects())[0]!.built).toMatchObject({ ok: true });
    expect(events.job?.map((j) => [j.title, j.state])).toEqual(expect.arrayContaining([['Building Ruby Mod', 'running'], ['Building Ruby Mod', 'done']]));
    // The job says which project it builds, so that project's page can show how far it is.
    expect(events.job?.every((j) => j.studioId === project.id && j.instanceId === undefined)).toBe(true);
    // What the first launch settles is kept, as a launch would keep it.
    expect((await service.program.snapshot()).instances[0]).toMatchObject({ loaderVersion: '0.18.4', javaMajor: java.major });
    expect(await service.program.content(instance.id, 'mod')).toMatchObject([{ file: 'ruby_mod-studio.jar', enabled: true }]);
  });

  it('resolves with what the compiler found, and leaves the build before in the instance', async (context) => {
    if (!java) return context.skip();
    const instance = await service.program.createInstance(setup);
    const project = await service.program.createStudioProject({ name: 'Ruby Mod', instanceId: instance.id });
    await service.program.buildStudioProject(project.id);
    await change(project.folder, 'LOGGER.info', 'LOGGER.shout');
    const build = await service.program.buildStudioProject(project.id);
    expect(build).toMatchObject({ ok: false, problems: [{ file: 'src/main/java/studio/ruby_mod/RubyMod.java', line: 13, error: true }] });
    expect(build.file).toBeUndefined();
    expect(await readdir(join(gameDir(instance.id), 'mods'))).toEqual(['ruby_mod-studio.jar']);
    expect((await service.program.studioProjects())[0]!.built).toMatchObject({ ok: false });
  });

  it('fails when the game itself can not be got ready, or the instance is gone', async () => {
    const instance = await service.program.createInstance(setup);
    const project = await service.program.createStudioProject({ name: 'Ruby Mod', instanceId: instance.id });
    game.fails = "Couldn't reach piston-meta.mojang.com. Check your connection and try again.";
    await expect(service.program.buildStudioProject(project.id)).rejects.toThrow("Couldn't reach piston-meta.mojang.com");
    expect(events.job?.at(-1)).toMatchObject({ title: 'Building Ruby Mod', state: 'failed' });
    game.fails = '';
    await service.program.deleteInstance(instance.id);
    await expect(service.program.buildStudioProject(project.id)).rejects.toThrow('The instance that Ruby Mod was made for is gone.');
  });
});

describe('trying a mod in the game', () => {
  it('builds it, starts the game, sees it load and closes the game again', async (context) => {
    if (!java) return context.skip();
    const instance = await service.program.createInstance(setup);
    const project = await service.program.createStudioProject({ name: 'Ruby Mod', instanceId: instance.id });
    const test = await service.program.testStudioProject(project.id);
    expect(test.build).toMatchObject({ ok: true, file: 'ruby_mod-studio.jar' });
    expect(test.outcome).toBe('loaded');
    expect(test.log).toEqual([]);
    expect((await service.program.snapshot()).sessions).toMatchObject([{ instanceId: instance.id, phase: 'ended' }]);
    // The mod's own line is in the game's log: its code ran.
    expect((await service.program.log(instance.id)).map((l) => l.text)).toContain('ruby_mod is ready');
    expect(service.activity()).toEqual([]);
  }, 60_000);

  it('says what the game said when the mod makes it crash', async (context) => {
    if (!java) return context.skip();
    const instance = await service.program.createInstance(setup);
    const project = await service.program.createStudioProject({ name: 'Ruby Mod', instanceId: instance.id });
    await change(project.folder, 'LOGGER.info("ruby_mod is ready");', 'throw new IllegalStateException("no rubies in this world");');
    const test = await service.program.testStudioProject(project.id);
    expect(test.build.ok).toBe(true);
    expect(test.outcome).toBe('crashed');
    expect(test.log.map((l) => l.text)).toEqual([
      "Could not execute entrypoint stage 'main' due to errors, provided by 'ruby_mod' at 'studio.ruby_mod.RubyMod'!",
      'java.lang.IllegalStateException: no rubies in this world',
      // The launcher's own line. The stand-in ends by itself, where the real game can stay open with a message.
      'Game closed, exit code 1',
    ]);
    await vi.waitFor(async () => expect((await service.program.snapshot()).sessions).toMatchObject([{ phase: 'ended' }]), { timeout: 15_000 });
  }, 60_000);

  it('starts nothing when the mod does not build', async (context) => {
    if (!java) return context.skip();
    const instance = await service.program.createInstance(setup);
    const project = await service.program.createStudioProject({ name: 'Ruby Mod', instanceId: instance.id });
    await change(project.folder, 'LOGGER.info', 'LOGGER.shout');
    const test = await service.program.testStudioProject(project.id);
    expect(test).toMatchObject({ build: { ok: false }, log: [] });
    expect(test.outcome).toBeUndefined();
    expect((await service.program.snapshot()).sessions).toEqual([]);
  }, 60_000);

  it('leaves the game open when asked to, and builds nothing while it runs', async (context) => {
    if (!java) return context.skip();
    const instance = await service.program.createInstance(setup);
    const project = await service.program.createStudioProject({ name: 'Ruby Mod', instanceId: instance.id });
    const test = await service.program.testStudioProject(project.id, { keep: true });
    expect(test.outcome).toBe('loaded');
    expect((await service.program.snapshot()).sessions).toMatchObject([{ instanceId: instance.id, phase: 'running' }]);
    await expect(service.program.buildStudioProject(project.id)).rejects.toThrow('Close the game first.');
    await expect(service.program.testStudioProject(project.id)).rejects.toThrow('Close the game first.');
  }, 60_000);

  it('gives up waiting after the time it was given', async (context) => {
    if (!java) return context.skip();
    const instance = await service.program.createInstance(setup);
    const project = await service.program.createStudioProject({ name: 'Ruby Mod', instanceId: instance.id });
    // A mod that keeps the game from ever getting to its title screen.
    await change(project.folder, 'LOGGER.info("ruby_mod is ready");', 'try { Thread.sleep(600_000); } catch (InterruptedException e) { }');
    const test = await service.program.testStudioProject(project.id, { timeout: 2 });
    expect(test.outcome).toBe('timeout');
    expect(test.log.map((l) => l.text).join('\n')).toContain('- ruby_mod 0.1.0');
  }, 60_000);

  it('just ends when the launch is cancelled before the game is there', async (context) => {
    if (!java) return context.skip();
    const instance = await service.program.createInstance(setup);
    const project = await service.program.createStudioProject({ name: 'Ruby Mod', instanceId: instance.id });
    game.thenWaits = true;
    const trying = service.program.testStudioProject(project.id);
    // The build comes first, and takes a moment.
    await vi.waitFor(async () => expect((await service.program.snapshot()).sessions).toMatchObject([{ phase: 'launching' }]), { timeout: 30_000 });
    await service.program.stop(instance.id);
    const test = await trying;
    expect(test).toMatchObject({ build: { ok: true }, outcome: 'closed' });
    // Nothing went wrong, so all there is to show is how far the launch had got.
    expect(test.log.map((l) => l.text)).toEqual(['Getting ready']);
  }, 60_000);

  it('fails when the game could not be started at all, which says nothing about the mod', async (context) => {
    if (!java) return context.skip();
    const instance = await service.program.createInstance(setup);
    const project = await service.program.createStudioProject({ name: 'Ruby Mod', instanceId: instance.id });
    game.thenJava = join(data, 'no', 'such', 'java');
    await expect(service.program.testStudioProject(project.id)).rejects.toThrow("Couldn't start Java");
    expect((await service.program.snapshot()).sessions).toMatchObject([{ phase: 'ended' }]);
  }, 60_000);
});

describe('the Visual view', () => {
  it('changes the mod for anyone, and asks the window before it removes something', async () => {
    const instance = await service.program.createInstance(setup);
    const project = await service.program.createStudioProject({ name: 'Ruby Mod', instanceId: instance.id });
    expect((await service.api.studioVisual(project.id)).things).toEqual([]);
    const added = await service.api.changeStudioVisual(project.id, { type: 'add', kind: 'item', name: 'Ruby' });
    expect(added).toMatchObject({ made: 'ruby_mod:ruby', done: true, visual: { things: [{ id: 'ruby_mod:ruby', name: 'Ruby', visual: true }] } });
    const texture = added.visual.things[0]!.texture!;
    expect(await service.api.studioTexture(project.id, texture)).toMatchObject({ width: 16, height: 16 });

    expect(await service.api.changeStudioVisual(project.id, { type: 'remove', id: 'ruby_mod:ruby' })).toMatchObject({ done: false, visual: { things: [{ id: 'ruby_mod:ruby' }] } });
    expect(asks).toEqual(['Remove ruby_mod:ruby?']);
    expect(await service.program.changeStudioVisual(project.id, { type: 'remove', id: 'ruby_mod:ruby' })).toMatchObject({ done: true, visual: { things: [] } });
    await expect(service.api.changeStudioVisual(project.id, { type: 'nonsense' } as never)).rejects.toThrow("isn't a change");
    await expect(service.api.changeStudioVisual('gone', { type: 'add', kind: 'item', name: 'Ruby' })).rejects.toThrow('no longer exists');
    // The game's items are only listed once the instance was got ready, which nothing here did.
    expect(await service.api.studioGameItems(project.id)).toEqual([]);
  });

});
