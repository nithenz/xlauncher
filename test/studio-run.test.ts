import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Prepared } from '../src/main/core/launch';
import type { Answer, Listener, Question } from '../src/main/core/studio/agent';

/**
 * The AI in Studio from end to end, with stand-ins for the two things a test can't have: the game
 * is the small one the other Studio tests start, and the model is a script that says what a model
 * would. Everything between them is the launcher itself.
 */

/** What a launch would have downloaded. Here it is a stand-in game, built in the test. */
const game = vi.hoisted(() => ({ prepared: undefined as unknown, asked: 0, thenWaits: false }));
vi.mock('../src/main/core/launch', async (original) => ({
  ...(await original<typeof import('../src/main/core/launch')>()),
  prepare: vi.fn(async (_instance: unknown, _dir: unknown, options: { signal: AbortSignal; onProgress(p: object): void }) => {
    options.onProgress({ title: 'Getting ready', pct: 50, step: 'client', steps: [] });
    // A build asks first, and the launch after it asks again. Getting ready for the launch can take until someone cancels it.
    if (++game.asked > 1 && game.thenWaits) await new Promise((_, fail) => options.signal.addEventListener('abort', () => fail(options.signal.reason as Error)));
    return game.prepared;
  }),
}));

type Turn = (question: Question, listener: Listener) => Answer | Promise<Answer>;
/** The model: what it answers turn after turn, and what it was opened with and asked. */
const ai = vi.hoisted(() => ({ turns: [] as unknown[], opened: [] as unknown[], asked: [] as unknown[], checked: [] as unknown[] }));
vi.mock('../src/main/core/studio/anthropic', () => ({
  openModel: (options: object) => {
    ai.opened.push(options);
    let turn = 0;
    return {
      ask: async (question: Question, listener: Listener) => {
        ai.asked.push(structuredClone(question));
        return (ai.turns[Math.min(turn++, ai.turns.length - 1)] as Turn)(question, listener);
      },
    };
  },
  checkKey: async (options: { model: string }) => (ai.checked.push(options), { ok: true, model: options.model }),
}));

const { exists } = await import('../src/main/core/files');
const { gameDir } = await import('../src/main/core/instances');
const { host } = await import('../src/main/core/platform');
const { Service } = await import('../src/main/service');
const { bringCompiler, kit, standIns } = await import('./studio-kit');
type Outside = import('../src/main/service').Outside;
type Events = import('../src/shared/types').Events;
type StudioRun = import('../src/shared/types').StudioRun;

const java = await kit();
const made = java && (await standIns(java));
const setup = { name: 'Petal Creek', scene: 'cherry', mc: '26.1', loader: 'fabric', ram: 1 } as const;
const KEY = 'sk-ant-api03-not-a-real-key-0123456789abcd';
let data: string;
let service: InstanceType<typeof Service>;
let events: { [K in keyof Events]?: Events[K][] };

const around = (): Outside => ({
  dir: data,
  version: '0.0.0',
  clientId: '',
  vault: { available: () => false, lock: (text) => text, unlock: (text) => text },
  describe: async () => ({ label: '0.0.0', about: [] }),
  drawFace: async () => undefined,
  emit: (name, payload) => void ((events[name] ??= []) as unknown[]).push(structuredClone(payload)),
  settingsChanged: () => {},
  activityChanged: () => {},
  open: async () => {},
  reveal: async () => {},
  browse: async () => {},
  copy: async () => {},
});

beforeEach(async () => {
  data = await mkdtemp(join(tmpdir(), 'xl studio run-'));
  events = {};
  Object.assign(game, { asked: 0, thenWaits: false });
  Object.assign(ai, { turns: [], opened: [], asked: [], checked: [] });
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

const usage = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
function answer(content: object[]): Answer {
  const stop_reason = content.some((block) => (block as { type: string }).type === 'tool_use') ? 'tool_use' : 'end_turn';
  return { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'stand-in', content, stop_reason, stop_details: null, usage } as never, broken: new Set() };
}
const call = (id: string, name: string, input: object = {}) => ({ type: 'tool_use', id, name, input });
const words = (text: string) => ({ type: 'text', text });
/** What the model was told about its calls in the turn before, by the calls' ids. */
const told = (question: Question) => Object.fromEntries(
  (question.messages.at(-1)!.content as { tool_use_id: string; content: { text: string }[] }[]).map((result) => [result.tool_use_id, result.content[0]!.text]),
);
/** Waits for the run of a project to be over, and gives the last word on it. */
const over = (projectId: string) => vi.waitFor(() => {
  const last = events.studioRun?.findLast((event) => event.projectId === projectId && event.type === 'run' && event.run.state !== 'running');
  if (last?.type !== 'run') throw new Error('The run is still going.');
  return last.run;
}, { timeout: 60_000, interval: 50 });

async function ready() {
  const instance = await service.program.createInstance(setup);
  const project = await service.program.createStudioProject({ name: 'Ruby Mod', instanceId: instance.id });
  return { instance, project };
}

describe("the player's key", () => {
  it('is kept in the data folder, said to be there, and never given back', async () => {
    expect(await service.program.studioKey()).toEqual({ set: false });
    await expect(service.program.checkStudioKey()).rejects.toThrow('needs an Anthropic API key');
    await expect(service.program.setStudioKey('sk-not-anthropic')).rejects.toThrow("isn't an Anthropic API key");
    expect(await service.program.setStudioKey(KEY)).toEqual({ set: true, hint: '…abcd', kept: 'file' });
    expect(await service.program.studioKey()).toEqual({ set: true, hint: '…abcd', kept: 'file' });
    if (process.platform !== 'win32') expect((await stat(join(data, 'studio-key.json'))).mode & 0o777).toBe(0o600);

    // Asking whether it works asks about the model that is set, with the key that only the launcher has.
    await service.program.setSettings({ studioModel: 'claude-sonnet-5-6' });
    expect(await service.program.checkStudioKey()).toEqual({ ok: true, model: 'claude-sonnet-5-6' });
    expect(ai.checked).toEqual([{ key: KEY, model: 'claude-sonnet-5-6' }]);
    await service.program.setSettings({ studioModel: 'not a model; rm -rf' });
    expect((await service.program.snapshot()).settings.studioModel).toBe('claude-sonnet-5-6');

    expect(JSON.stringify([await service.program.snapshot(), events])).not.toContain(KEY);
    await service.program.clearStudioKey();
    expect(await service.program.studioKey()).toEqual({ set: false });
    expect(await exists(join(data, 'studio-key.json'))).toBe(false);
  });
});

describe('asking the AI', () => {
  it('needs a key, something to make, and a model and effort that can be', async () => {
    const { project } = await ready();
    ai.turns = [() => answer([words('Done.')])];
    await expect(service.program.startStudioRun(project.id, 'Add a ruby.')).rejects.toThrow('needs an Anthropic API key');
    await service.program.setStudioKey(KEY);
    await expect(service.program.startStudioRun(project.id, '   ')).rejects.toThrow('Say what to make.');
    await expect(service.program.startStudioRun(project.id, undefined as never)).rejects.toThrow('Say what to make.');
    await expect(service.program.startStudioRun(project.id, 'x'.repeat(8001))).rejects.toThrow('too much to ask for at once');
    await expect(service.program.startStudioRun('gone', 'Add a ruby.')).rejects.toThrow('no longer exists');
    await expect(service.program.startStudioRun(project.id, 'Add a ruby.', { model: 'no such; model' })).rejects.toThrow("isn't the name of a model");
    await expect(service.program.startStudioRun(project.id, 'Add a ruby.', { effort: 'enormous' as never })).rejects.toThrow('The effort is one of');
    expect(ai.opened).toEqual([]);
    expect(await service.program.studioRun(project.id)).toBeNull();
    expect(events.studioRun).toBeUndefined();

    // The model is the one in the settings unless another is asked for, for that time only.
    await service.program.startStudioRun(project.id, 'Add a ruby.');
    await over(project.id);
    events = {};
    await service.program.startStudioRun(project.id, 'And a sapphire.', { model: 'claude-sonnet-5-6', effort: 'low' });
    await over(project.id);
    expect(ai.opened).toEqual([{ key: KEY, model: 'claude-opus-5-6', effort: undefined }, { key: KEY, model: 'claude-sonnet-5-6', effort: 'low' }]);
    expect((await service.program.snapshot()).settings.studioModel).toBe('claude-opus-5-6');
  });

  it('writes the mod, builds it, reads what went wrong, fixes it and tries it in the game', async (context) => {
    if (!java) return context.skip();
    const { instance, project } = await ready();
    await service.program.setStudioKey(KEY);
    const file = 'src/main/java/studio/ruby_mod/RubyMod.java';
    const during: { activity: string[]; build?: unknown; second?: unknown; remove?: unknown } = { activity: [] };
    ai.turns = [
      () => answer([call('look', 'read_file', { path: file }), call('find', 'search_game', { query: 'ModInitializer' })]),
      // A mistake first, as a model makes them: a method the logger doesn't have.
      () => answer([call('edit', 'edit_file', { path: file, old_text: 'LOGGER.info("ruby_mod is ready");', new_text: 'LOGGER.shout("a ruby!");' }), call('build', 'build')]),
      async () => {
        // While it works, the project is the AI's: nobody else builds or deletes it, and a second request waits.
        during.activity = service.activity();
        during.build = await service.program.buildStudioProject(project.id).catch((error: Error) => error.message);
        during.remove = await service.program.deleteStudioProject(project.id).catch((error: Error) => error.message);
        during.second = await service.program.startStudioRun(project.id, 'And a sapphire.').catch((error: Error) => error.message);
        return answer([words('The logger has no shout. I use info.'), call('fix', 'edit_file', { path: file, old_text: 'LOGGER.shout(', new_text: 'LOGGER.info(' }), call('try', 'test_in_game')]);
      },
      () => answer([words('The mod says "a ruby!" when the game starts.')]),
    ] satisfies Turn[];

    const started = await service.program.startStudioRun(project.id, '  Say "a ruby!" when the game starts.  ');
    expect(started).toMatchObject({ projectId: project.id, prompt: 'Say "a ruby!" when the game starts.', model: 'claude-opus-5-6', state: 'running' });
    const run = await over(project.id);

    const [first, second, third, fourth] = ai.asked as Question[];
    // It is told what the project is and what it is built for, without being asked.
    const brief = first!.messages[0]!.content as string;
    for (const part of ['Name: Ruby Mod', 'Mod id: ruby_mod', 'studio.ruby_mod', 'Petal Creek: Minecraft 26.1, Fabric', 'no other mods', file, 'Say "a ruby!" when the game starts.']) expect(brief).toContain(part);
    expect(first!.system).toContain('You are the AI in Studio');
    expect(first!.system).toContain('a Fabric mod for Minecraft 26.1 or newer');
    expect(told(second!).look).toContain('LOGGER.info("ruby_mod is ready");');
    expect(told(second!).find!.split('\n')[0]).toBe('net/fabricmc/api/ModInitializer.class');
    // The compiler's own words reach the AI, with the place.
    expect(told(third!).build).toMatch(/It didn't build\.\nsrc\/main\/java\/studio\/ruby_mod\/RubyMod\.java:\d+: error: .*shout/);
    expect(told(fourth!).try).toContain('loaded: the game got to its title screen with the mod in its list of mods');

    expect(run).toMatchObject({ id: started.id, state: 'done', answer: 'The mod says "a ruby!" when the game starts.', usage: { turns: 4, input: 400, output: 80 } });
    expect(run.steps.map((step) => [step.tool, step.state, step.result])).toEqual([
      ['read_file', 'done', expect.any(String)],
      ['search_game', 'done', expect.stringContaining('found')],
      ['edit_file', 'done', 'Changed'],
      ['build', 'failed', '1 mistake'],
      ['note', 'done', undefined],
      ['edit_file', 'done', 'Changed'],
      ['test_in_game', 'done', 'The mod loaded'],
    ]);
    expect(run.steps.at(-1)).toMatchObject({ outcome: 'loaded', build: { ok: true, file: 'ruby_mod-studio.jar' } });
    expect(await readFile(join(project.folder, file), 'utf8')).toContain('LOGGER.info("a ruby!");');
    expect(await readdir(join(gameDir(instance.id), 'mods'))).toEqual(['ruby_mod-studio.jar']);
    // The game the try started is closed again.
    expect((await service.program.snapshot()).sessions.every((s) => s.phase === 'ended')).toBe(true);

    expect(during.activity).toEqual(['The AI is working on Ruby Mod.']);
    for (const refused of [during.build, during.remove, during.second]) expect(refused).toContain('The AI is working on Ruby Mod');
    expect(service.activity()).toEqual([]);

    // Everyone hears it from start to end, and it is written down in the project, where the AI's tools can't reach.
    const heard = events.studioRun!.filter((event) => event.runId === run.id);
    expect(heard[0]).toMatchObject({ type: 'run', run: { state: 'running' } });
    expect(heard.at(-1)).toEqual({ type: 'run', runId: run.id, projectId: project.id, run });
    expect(heard.filter((event) => event.type === 'step' && event.step.tool === 'test_in_game').map((event) => event.type === 'step' && event.step.state)).toEqual(['running', 'done']);
    expect(await service.program.studioRun(project.id)).toEqual(run);
    expect((JSON.parse(await readFile(join(project.folder, 'ai.json'), 'utf8')) as { runs: StudioRun[] }).runs).toEqual([run]);
    expect(JSON.stringify([events, run])).not.toContain(KEY);

    // The next request knows what was asked before, and the project can be built by hand again.
    ai.asked.length = 0;
    ai.turns = [() => answer([call('files', 'list_files'), call('own', 'read_file', { path: 'ai.json' })]), () => answer([words('Nothing to add.')])];
    await service.program.startStudioRun(project.id, 'Anything else?');
    const next = await vi.waitFor(async () => {
      const last = await service.program.studioRun(project.id);
      if (last?.prompt !== 'Anything else?' || last.state === 'running') throw new Error('The run is still going.');
      return last;
    }, { timeout: 30_000 });
    const [again, after] = ai.asked as Question[];
    expect(again!.messages[0]!.content).toContain('1. The player asked: Say "a ruby!" when the game starts.\n   You answered: The mod says "a ruby!" when the game starts.');
    expect(told(after!).files).not.toContain('ai.json');
    expect(told(after!).own).toContain('belongs to Studio');
    expect(next.state).toBe('done');
    expect((JSON.parse(await readFile(join(project.folder, 'ai.json'), 'utf8')) as { runs: StudioRun[] }).runs.map((r) => r.prompt)).toEqual(['Say "a ruby!" when the game starts.', 'Anything else?']);
    expect(await service.program.buildStudioProject(project.id)).toMatchObject({ ok: true });
  }, 30_000);

  it('stops when it is told to, closes the game it started and leaves the project free', async (context) => {
    if (!java) return context.skip();
    const { instance, project } = await ready();
    await service.program.setStudioKey(KEY);
    // The game never gets past getting ready, as a download that hangs would have it.
    game.thenWaits = true;
    ai.turns = [() => answer([call('try', 'test_in_game')])];
    await service.program.startStudioRun(project.id, 'Add a ruby.');
    await vi.waitFor(async () => expect((await service.program.snapshot()).sessions.find((s) => s.instanceId === instance.id)?.phase).toBe('launching'), { timeout: 30_000 });

    await service.program.stopStudioRun(project.id);
    // Stopping is over when it has stopped: the run is written down and the game is gone.
    const run = (await service.program.studioRun(project.id))!;
    expect(run).toMatchObject({ state: 'stopped', error: expect.stringContaining('Stopped before it was done'), answer: '' });
    expect(run.steps).toMatchObject([{ tool: 'test_in_game', state: 'failed', result: 'Stopped' }]);
    expect((await service.program.snapshot()).sessions.every((s) => s.phase === 'ended')).toBe(true);
    expect(events.studioRun!.at(-1)).toMatchObject({ type: 'run', run: { state: 'stopped' } });
    expect(service.activity()).toEqual([]);
    await service.program.stopStudioRun(project.id);

    game.thenWaits = false;
    ai.turns = [() => answer([words('Done.')])];
    await service.program.startStudioRun(project.id, 'Now add it.');
    await vi.waitFor(async () => expect(await service.program.studioRun(project.id)).toMatchObject({ prompt: 'Now add it.', state: 'done' }));
  });

  it('is stopped when the launcher closes', async () => {
    const { project } = await ready();
    await service.program.setStudioKey(KEY);
    ai.turns = [((_question, listener) => new Promise((_, fail) => listener.signal.addEventListener('abort', () => fail(listener.signal.reason as Error)))) satisfies Turn];
    await service.program.startStudioRun(project.id, 'Add a ruby.');
    expect(service.activity()).toEqual(['The AI is working on Ruby Mod.']);
    await service.dispose();
    expect(service.activity()).toEqual([]);
    expect(await service.program.studioRun(project.id)).toMatchObject({ state: 'stopped' });
  });
});
