import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exists } from '../src/main/core/files';
import { paths, setRoot } from '../src/main/core/paths';
import { CutOff, NOTES, SYSTEM, TRIES, TURNS, WORLD_TRIES, work, type Answer, type Listener, type Model, type Question } from '../src/main/core/studio/agent';
import { describeClass } from '../src/main/core/studio/classfile';
import { codeOf } from '../src/main/core/studio/decompile';
import { CHAPTERS } from '../src/main/core/studio/guides';
import { StudioKeyStore } from '../src/main/core/studio/key';
import { color, encodePng, enlarge, pngSize } from '../src/main/core/studio/png';
import { openReference } from '../src/main/core/studio/reference';
import { describeCall, inside, runTool, TOOLS, type Workbench } from '../src/main/core/studio/tools';
import { runWith } from '../src/shared/studio';
import { STUDIO_TOOLS, type StudioBuild, type StudioProject, type StudioRun, type StudioRunEvent, type StudioWorldTest } from '../src/shared/types';
import { bringCompiler, kit, standIns } from './studio-kit';

const java = await kit();
const made = java && (await standIns(java));
afterAll(async () => void (made && (await rm(made.dir, { recursive: true, force: true }))));

let dir: string;
beforeEach(async () => void (dir = await mkdtemp(join(tmpdir(), 'xl studio ai-'))));
afterEach(() => rm(dir, { recursive: true, force: true }));

const KEY = 'sk-ant-api03-not-a-real-key-0123456789abcd';

describe("the player's key", () => {
  const without = { available: () => false, lock: (text: string) => text, unlock: (text: string) => text };
  const keychain = {
    available: () => true,
    lock: (text: string) => Buffer.from(`locked:${text}`).toString('base64'),
    unlock: (text: string) => {
      const plain = Buffer.from(text, 'base64').toString();
      if (!plain.startsWith('locked:')) throw new Error('not ours');
      return plain.slice(7);
    },
  };
  /** A launcher without a keychain can't read what one with a keychain locked. */
  const blind = { ...without, unlock: () => { throw new Error('no keychain'); } };

  it('is not there until it is given, and only a real one is taken', async () => {
    const store = new StudioKeyStore(join(dir, 'studio-key.json'), without);
    expect(await store.info()).toEqual({ set: false });
    await expect(store.get()).rejects.toThrow('needs an Anthropic API key');
    for (const wrong of ['', 'sk-proj-1234567890abcdef1234', 'sk-ant-short', undefined, 7, `${KEY} and more`]) {
      await expect(store.set(wrong)).rejects.toThrow("isn't an Anthropic API key");
    }
    expect(await exists(join(dir, 'studio-key.json'))).toBe(false);
  });

  it('is kept in a file only its owner can read where there is no keychain, and never given back whole', async () => {
    const file = join(dir, 'studio-key.json');
    const store = new StudioKeyStore(file, without);
    const said = await store.set(`  ${KEY}\n`);
    expect(said).toEqual({ set: true, hint: '…abcd', kept: 'file' });
    expect(JSON.stringify(said)).not.toContain(KEY);
    expect(await store.info()).toEqual(said);
    expect(await store.get()).toBe(KEY);
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);
    await store.clear();
    expect(await store.info()).toEqual({ set: false });
    await store.clear();
  });

  it('is encrypted where there is a keychain, which a launcher without one says it can not read', async () => {
    const file = join(dir, 'studio-key.json');
    const store = new StudioKeyStore(file, keychain);
    expect(await store.set(KEY)).toEqual({ set: true, hint: '…abcd', kept: 'keychain' });
    expect(await readFile(file, 'utf8')).not.toContain(KEY);
    expect(await store.get()).toBe(KEY);

    const windowless = new StudioKeyStore(file, blind);
    expect(await windowless.info()).toEqual({ set: true, hint: '…abcd', kept: 'keychain' });
    await expect(windowless.get()).rejects.toThrow('added in the XLauncher window');
    // Given again without the window, it is kept in the open, where both can read it.
    await windowless.set(KEY);
    expect(await store.get()).toBe(KEY);
    expect(await store.info()).toMatchObject({ kept: 'file' });
  });
});

describe('textures', () => {
  it('are written as PNG files that say their size and hold their pixels', () => {
    const rgba = Uint8Array.from([255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 255, 0, 0, 0, 0]);
    const png = encodePng({ width: 2, height: 2, rgba });
    expect(pngSize(png)).toEqual({ width: 2, height: 2 });
    expect(pngSize(Buffer.from('not a picture, whatever its name says'))).toBeUndefined();
    // The pixels are after the header, each row behind a byte that says it isn't filtered.
    const data = png.subarray(png.indexOf('IDAT') + 4, png.indexOf('IEND') - 8);
    expect([...inflateSync(data)]).toEqual([0, 255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 0, 255, 255, 0, 0, 0, 0]);
    expect(() => encodePng({ width: 3, height: 2, rgba })).toThrow('wrong number of pixels');
  });

  it('are enlarged pixel by pixel, and colors are read as the web writes them', () => {
    const big = enlarge({ width: 2, height: 1, rgba: Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]) }, 2);
    expect(big).toMatchObject({ width: 4, height: 2 });
    expect([...big.rgba]).toEqual([1, 2, 3, 4, 1, 2, 3, 4, 5, 6, 7, 8, 5, 6, 7, 8, 1, 2, 3, 4, 1, 2, 3, 4, 5, 6, 7, 8, 5, 6, 7, 8]);
    expect(color('#fff')).toEqual([255, 255, 255, 255]);
    expect(color(' #C0392B ')).toEqual([192, 57, 43, 255]);
    expect(color('#00000080')).toEqual([0, 0, 0, 128]);
    expect(color('red')).toBeUndefined();
    expect(color('#12345')).toBeUndefined();
  });
});

const project = (folder: string): StudioProject => ({ id: 'ruby-1a2b3c', name: 'Ruby', kind: 'mod', modId: 'ruby', instanceId: 'petal', created: 0, folder });
const built: StudioBuild = { ok: true, problems: [], file: 'ruby-studio.jar', seconds: 1.5 };
const bench = (folder: string, more: Partial<Workbench> = {}): Workbench => ({
  project: project(folder),
  build: async () => built,
  test: async () => ({ build: built, outcome: 'loaded', log: [] }),
  worldTest: async () => ({ build: built, outcome: 'passed', tests: [], problems: [], log: [] }),
  reference: async () => openReference(made ? [made.api, made.game] : []),
  code: async (path, signal) => codeOf(openReference(made ? [made.api, made.game] : []), path, java!.java, signal),
  ...more,
});
const never = new AbortController().signal;

describe('what the AI can reach', () => {
  it('is the list it is told about, and nothing else', async () => {
    expect(TOOLS.map((tool) => tool.name)).toEqual([...STUDIO_TOOLS]);
    expect(TOOLS.every((tool) => tool.eager_input_streaming === true && tool.input_schema.type === 'object' && tool.description)).toBe(true);
    expect(JSON.stringify(TOOLS)).not.toMatch(/shell|bash|command line|http/i);
    expect(await runTool('run_command', { command: 'ls' }, bench(dir), never)).toMatchObject({ failed: true, text: expect.stringContaining('There is no tool called run_command') });
    expect(describeCall('run_command', {})).toBeUndefined();
  });

  it("stays inside the project's folder, whatever the path is made of", async () => {
    const root = join(dir, 'project');
    const outside = join(dir, 'elsewhere');
    await mkdir(join(root, 'src'), { recursive: true });
    await mkdir(outside);
    await writeFile(join(outside, 'secret.txt'), 'not for the AI');
    for (const path of ['../elsewhere/secret.txt', 'src/../../elsewhere/secret.txt', join(outside, 'secret.txt'), '/etc/passwd', 'C:/Windows/win.ini', 'src\\..\\..\\x', 'src//x', 'src/./x', '', '   ', 'a\0b', 7, undefined]) {
      await expect(inside(root, path), String(path)).rejects.toThrow();
    }
    // What Studio keeps for itself in the folder isn't the AI's to change.
    for (const path of ['project.json', 'ai.json', 'build/classes/Evil.class']) await expect(inside(root, path)).rejects.toThrow('belongs to Studio');
    expect(await inside(root, './src/main/java/New.java')).toEqual({ path: join(root, 'src', 'main', 'java', 'New.java'), name: 'src/main/java/New.java' });

    if (process.platform === 'win32') return;
    // A link in the folder that leads out of it, to something that is there and to something that isn't yet.
    await symlink(outside, join(root, 'src', 'out'));
    await symlink(join(outside, 'not-yet.txt'), join(root, 'src', 'later.txt'));
    await expect(inside(root, 'src/out/secret.txt')).rejects.toThrow("leads out of the project's folder");
    await expect(inside(root, 'src/later.txt')).rejects.toThrow("leads out of the project's folder");
    expect(await runTool('read_file', { path: 'src/out/secret.txt' }, bench(root), never)).toMatchObject({ failed: true });
    expect(await runTool('write_file', { path: 'src/later.txt', content: 'x' }, bench(root), never)).toMatchObject({ failed: true });
    expect(await exists(join(outside, 'not-yet.txt'))).toBe(false);
  });

  it('writes, reads, changes and deletes files, and says what was wrong when it can not', async () => {
    const at = bench(dir);
    const file = 'src/main/java/studio/ruby/Ruby.java';
    expect(await runTool('write_file', { path: file, content: 'class Ruby {\n  int shine = 1;\n}\n' }, at, never)).toMatchObject({ text: `Wrote ${file}, 4 lines.` });
    expect(await runTool('list_files', {}, at, never)).toMatchObject({ text: `${file}  32`, result: '1 file' });
    expect((await runTool('read_file', { path: file }, at, never)).text).toContain('int shine = 1;');
    expect((await runTool('read_file', { path: file, from_line: 2, to_line: 2 }, at, never)).text).not.toContain('class Ruby');

    expect(await runTool('edit_file', { path: file, old_text: 'shine = 1', new_text: 'shine = $1' }, at, never)).toMatchObject({ text: `Changed ${file}.` });
    expect(await readFile(join(dir, file), 'utf8')).toBe('class Ruby {\n  int shine = $1;\n}\n');
    expect(await runTool('edit_file', { path: file, old_text: 'glow', new_text: 'x' }, at, never)).toMatchObject({ failed: true, text: expect.stringContaining("isn't in") });
    expect(await runTool('edit_file', { path: file, old_text: '\n', new_text: 'x' }, at, never)).toMatchObject({ failed: true, text: expect.stringContaining('3 times') });
    expect(await runTool('write_file', { path: file }, at, never)).toMatchObject({ failed: true, text: expect.stringContaining('content is missing') });
    expect(await runTool('write_file', { path: 'a.png', content: 'x' }, at, never)).toMatchObject({ failed: true, text: expect.stringContaining('draw_texture') });
    expect(await runTool('write_file', { path: 'big.txt', content: 'x'.repeat(600_000) }, at, never)).toMatchObject({ failed: true });
    expect(await runTool('read_file', { path: 'src/none.txt' }, at, never)).toMatchObject({ failed: true, text: expect.stringContaining('There is no file') });
    expect(await runTool('write_file', ['not', 'an', 'object'], at, never)).toMatchObject({ failed: true });

    expect(await runTool('delete_file', { path: file }, at, never)).toMatchObject({ text: `Deleted ${file}.` });
    // The folders that only held it go with it, but not the project's own.
    expect(await exists(join(dir, 'src'))).toBe(false);
    expect(await exists(dir)).toBe(true);
    expect(await runTool('delete_file', { path: file }, at, never)).toMatchObject({ failed: true });
  });

  it('draws a texture from a palette and rows, and shows it enlarged', async () => {
    const at = bench(dir);
    const path = 'src/main/resources/assets/ruby/textures/item/ruby.png';
    const drawn = await runTool('draw_texture', { path, palette: { r: '#c0392b', w: '#ffffff80' }, rows: ['.r', 'rw'] }, at, never);
    expect(drawn.failed).toBeUndefined();
    const file = await readFile(join(dir, path));
    expect(pngSize(file)).toEqual({ width: 2, height: 2 });
    expect(pngSize(drawn.pictures![0]!)!.width).toBeGreaterThan(2);
    expect(await runTool('read_file', { path }, at, never)).toMatchObject({ text: expect.stringContaining('2 by 2 pixels'), pictures: [file] });

    const wrong = (input: object) => runTool('draw_texture', { path, palette: { r: '#c0392b' }, rows: ['r'], ...input }, at, never);
    expect(await wrong({ path: 'ruby.txt' })).toMatchObject({ failed: true, text: expect.stringContaining('.png') });
    expect(await wrong({ rows: ['rr', 'r'] })).toMatchObject({ failed: true, text: expect.stringContaining('Row 2 has 1 pixels') });
    expect(await wrong({ rows: ['rx'] })).toMatchObject({ failed: true, text: expect.stringContaining('"x"') });
    expect(await wrong({ palette: { r: 'reddish' } })).toMatchObject({ failed: true });
    expect(await wrong({ palette: { red: '#f00' } })).toMatchObject({ failed: true });
    expect(await wrong({ rows: ['r'.repeat(513)] })).toMatchObject({ failed: true });
  });

  it('looks things up in what the mod is built against, and shows a class as its declaration', async (context) => {
    if (!made) return context.skip();
    const at = bench(dir);
    const found = await runTool('search_game', { query: 'mod initializer' }, at, never);
    expect(found.text.split('\n')[0]).toBe('net/fabricmc/api/ModInitializer.class');
    expect(await runTool('search_game', { query: 'no such thing anywhere' }, at, never)).toMatchObject({ result: 'Nothing found' });
    // By the path the search gave, or by the name code uses.
    for (const path of ['net/fabricmc/api/ModInitializer.class', 'net.fabricmc.api.ModInitializer']) {
      const shown = await runTool('read_game', { path }, at, never);
      expect(shown.text).toContain('public interface ModInitializer');
      expect(shown.text).toContain('void onInitialize()');
    }
    const factory = await runTool('read_game', { path: 'org.slf4j.LoggerFactory', find: 'getlogger' }, at, never);
    expect(factory.text).toContain('public static Logger getLogger(String);');
    expect(factory.text).toContain('Full names: org.slf4j.Logger');
    expect((await runTool('read_game', { path: 'fabric.mod.json' }, at, never)).text).toContain('loader_api');
    expect(await runTool('read_game', { path: 'net.minecraft.Nothing' }, at, never)).toMatchObject({ failed: true });
    expect(() => describeClass(Buffer.from('not a class at all'))).toThrow("isn't a Java class");
  });

  it('shows the code inside a class of the game, in parts when it is long', async (context) => {
    if (!made || !java?.decompiler) return context.skip();
    await setRoot(join(dir, 'data'));
    await bringCompiler();
    const at = bench(dir);
    // By the name code uses, or by the path the search gave.
    const whole = await runTool('read_game_code', { path: 'game.Main' }, at, never);
    expect(whole.failed).toBeUndefined();
    expect(whole.text).toMatch(/^1: package game;/);
    expect(whole.text).toContain('static void say(String ');
    // What is inside a method, which the outline leaves out.
    expect(whole.text).toContain('System.out.println(');
    expect((await runTool('read_game', { path: 'game.Main' }, at, never)).text).not.toContain('System.out.println(');
    const total = whole.text.split('\n').length;
    expect(whole.result).toBe(`${total} lines`);

    const hits = await runTool('read_game_code', { path: 'game/Main.class', find: 'VOID SAY' }, at, never);
    const line = Number(/^(\d+): /.exec(hits.text)?.[1]);
    expect(hits.text.split('\n')).toHaveLength(1);
    const part = await runTool('read_game_code', { path: 'game.Main', from_line: line, to_line: line + 1 }, at, never);
    expect(part.text.split('\n')).toEqual([`Lines ${line} to ${line + 1} of ${total}:`, expect.stringContaining('static void say('), expect.stringMatching(new RegExp(`^${line + 1}: `))]);
    expect(await runTool('read_game_code', { path: 'game.Main', find: 'no such thing' }, at, never)).toMatchObject({ result: 'Nothing found' });

    // Worked out once, and kept.
    const kept = join(paths.cache, 'studio', 'code');
    expect((await readdir(kept)).filter((name) => name.endsWith('.java'))).toHaveLength(1);
    expect((await readdir(kept)).some((name) => name.startsWith('work-'))).toBe(false);
    const again = bench(dir, { code: async (path) => codeOf(openReference([made.api, made.game]), path, join(dir, 'no java here')) });
    expect((await runTool('read_game_code', { path: 'game.Main' }, again, never)).text).toBe(whole.text);

    expect(await runTool('read_game_code', { path: 'game.Nothing' }, at, never)).toMatchObject({ failed: true, text: expect.stringContaining('search_game') });
    expect(await runTool('read_game_code', { path: 'fabric.mod.json' }, at, never)).toMatchObject({ failed: true, text: expect.stringContaining("isn't a class") });
    expect(await runTool('read_game_code', { path: 'game.Main', from_line: total + 5 }, at, never)).toMatchObject({ failed: true });
    expect(describeCall('read_game_code', { path: 'net.minecraft.world.item.Item' })).toMatchObject({ title: 'Reading the code of Item in the game' });
  });

  it('shows a long class as a list of where its methods start', async () => {
    const methods = Array.from({ length: 300 }, (_, n) => `   public int method${n}(int value) {\n      return value + ${n}; // ${'x'.repeat(200)}\n   }\n`);
    const code = `package big;\n\npublic class Big {\n${methods.join('\n')}\n   static {\n      int x = 1;\n   }\n\n   public static class Inner {\n      void deep() {\n         if (true) {\n         }\n      }\n   }\n}\n`;
    const at = bench(dir, {
      reference: async () => ({ search: async () => ({ paths: [], total: 0 }), read: async (path) => (path === 'big/Big.class' ? Buffer.alloc(1) : undefined), family: async () => undefined, names: async () => [], has: async () => true }),
      code: async (path) => ({ path, code }),
    });
    const listed = await runTool('read_game_code', { path: 'big.Big' }, at, never);
    expect(listed.failed).toBeUndefined();
    expect(listed.text).toContain('too much at once');
    expect(listed.text).toContain('4:    public int method0(int value)');
    expect(listed.text).toContain('public static class Inner');
    expect(listed.text).toContain('      void deep()');
    expect(listed.text).not.toContain('if (true)');
    expect(listed.text).not.toContain('static {');
    expect((await runTool('read_game_code', { path: 'big.Big', from_line: 4, to_line: 6 }, at, never)).text).toContain('5:       return value + 0;');
    expect(await runTool('read_game_code', { path: 'big.Big', from_line: 1, to_line: 1000 }, at, never)).toMatchObject({ failed: true, text: expect.stringContaining('fewer lines') });
  });

  it('tells how each test in a world went, and what the mod registered without files', async () => {
    const world = (test: Partial<StudioWorldTest>) => runTool('test_in_world', {}, bench(dir, { worldTest: async () => ({ build: built, tests: [], problems: [], log: [], ...test }) }), never);
    const failed = await world({
      outcome: 'failed',
      tests: [
        { name: 'ruby_tests:machine_smelts', ok: true, required: true, seconds: 0.5 },
        { name: 'ruby_tests:machine_keeps', ok: false, required: true, message: 'Expected ruby at 1, 2, 1' },
        { name: 'ruby_tests:machine_glows', ok: false, required: false },
      ],
      registered: { items: ['ruby:ruby', 'ruby:crusher'], blocks: ['ruby:crusher'] },
      problems: [{ file: '', line: 0, error: false, text: 'The mod registers the item ruby:ruby, which has no definition.' }],
      log: [{ time: '12:00:00', level: 'ERROR', text: 'ruby_tests:machine_keeps failed!' }],
    });
    expect(failed).toMatchObject({ failed: true, result: '1 of 3 tests passed', build: built });
    expect(failed.text).toContain('ended as failed:');
    expect(failed.text).toContain('passed  ruby_tests:machine_smelts  0.5 s');
    expect(failed.text).toContain('FAILED  ruby_tests:machine_keeps\n    Expected ruby at 1, 2, 1');
    expect(failed.text).toContain("failed, but needn't pass  ruby_tests:machine_glows");
    expect(failed.text).toContain('The mod registered 2 items and 1 block: ruby:ruby, ruby:crusher.');
    expect(failed.text).toContain('the project: remark: The mod registers the item ruby:ruby');
    expect(failed.text).toContain('12:00:00 ERROR ruby_tests:machine_keeps failed!');

    expect(await world({ outcome: 'passed', tests: [{ name: 'a', ok: true, required: true }] })).toMatchObject({ result: '1 of 1 test passed' });
    expect((await world({ outcome: 'passed', tests: [{ name: 'a', ok: true, required: true }] })).failed).toBe(false);
    expect(await world({ outcome: 'crashed' })).toMatchObject({ failed: true, result: 'The server crashed' });
    expect(await world({ outcome: 'none' })).toMatchObject({ failed: true, text: expect.stringContaining('@GameTest') });
    // Tests that don't build, and a mod that doesn't.
    const unbuilt = await world({ problems: [{ file: 'src/test/java/T.java', line: 4, error: true, text: 'Syntax error' }] });
    expect(unbuilt).toMatchObject({ failed: true, result: '1 mistake in the tests', text: expect.stringContaining('src/test/java/T.java:4: error: Syntax error') });
    expect(await world({ build: { ok: false, problems: [{ file: 'src/main/java/A.java', line: 1, error: true, text: 'no' }], seconds: 1 } })).toMatchObject({ failed: true, text: expect.stringContaining('no server was started') });
    // What stands in the way is told as it is, for the AI to pass on.
    const refused = await runTool('test_in_world', {}, bench(dir, { worldTest: async () => { throw new Error('Add Fabric API to the instance first.'); } }), never);
    expect(refused).toMatchObject({ failed: true, text: 'Add Fabric API to the instance first.' });
  });

  it('hands out a chapter of the guide by its name, and says which there are', async () => {
    const at = bench(dir);
    const machine = await runTool('read_guide', { chapter: 'Machine' }, at, never);
    expect(machine.failed).toBeUndefined();
    expect(machine.text).toMatch(/^# A machine with a screen/);
    expect(machine.text).toContain('AbstractFurnaceBlockEntity');
    expect((await runTool('read_guide', { chapter: 'recipe type' }, at, never)).text).toMatch(/^# A recipe type/);
    const none = await runTool('read_guide', { chapter: 'rockets' }, at, never);
    expect(none).toMatchObject({ failed: true, text: expect.stringContaining('machine: ') });
    // Every chapter is offered to the model by name, sends it to the game's own code, and stays short enough to read whole.
    const told = TOOLS.find((tool) => tool.name === 'read_guide')!.description!;
    for (const [name, chapter] of Object.entries(CHAPTERS)) {
      expect(told).toContain(`${name}: ${chapter.about}`);
      expect(chapter.text).toContain('read_game');
      expect(chapter.text.length).toBeLessThan(6000);
      expect(name).toMatch(/^[a-z_]+$/);
    }
    expect(describeCall('read_guide', { chapter: 'armor_and_tools' })).toMatchObject({ title: 'Reading the guide on armor and tools' });
  });

  it("draws a model of the mod's for the AI to look at, from the mod's own files first", async () => {
    const at = bench(dir, { reference: async () => ({ search: async () => ({ paths: [], total: 0 }), read: async () => undefined, family: async () => undefined, names: async () => [], has: async () => false }) });
    await runTool('draw_texture', { path: 'src/main/resources/assets/ruby/textures/block/ruby_block.png', palette: { r: '#c0392b' }, rows: ['rr', 'rr'] }, at, never);
    await runTool('write_file', { path: 'src/main/resources/assets/ruby/models/block/ruby_block.json', content: JSON.stringify({ textures: { all: 'ruby:block/ruby_block' }, elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces: { up: { texture: '#all' }, north: { texture: '#all' }, east: { texture: '#side' } } }] }) }, at, never);
    const shown = await runTool('preview_model', { model: 'ruby:block/ruby_block' }, at, never);
    expect(shown.pictures).toHaveLength(1);
    expect(pngSize(shown.pictures![0]!)).toEqual({ width: 256, height: 256 });
    expect(shown).toMatchObject({ failed: true, result: "1 thing it couldn't draw", text: expect.stringContaining('"#side", which it gives no picture for') });
    expect(shown.text).toContain('the north side on the right');
    expect(await runTool('preview_model', { model: 'ruby:block/nothing' }, at, never)).toMatchObject({ failed: true, text: expect.stringContaining('no model ruby:block/nothing') });
    // A name can't lead out of the mod's files.
    await writeFile(join(dir, 'outside.json'), '{}');
    for (const model of ['ruby:../../../../../outside', '../outside', '/etc/passwd', 'ruby:block\\x']) {
      const refused = await runTool('preview_model', { model }, at, never);
      expect(refused.failed).toBe(true);
      expect(refused.pictures).toBeUndefined();
    }
    expect(describeCall('preview_model', { model: 'ruby:block/ruby_block' })).toMatchObject({ title: 'Looking at the model ruby:block/ruby_block' });
  });

  it('says what a call is doing once it knows enough of it', () => {
    expect(describeCall('write_file', {}, false)).toBeUndefined();
    expect(describeCall('write_file', { path: 'src/A.java' }, false)).toEqual({ tool: 'write_file', title: 'Writing src/A.java', file: 'src/A.java' });
    expect(describeCall('build', {}, false)).toMatchObject({ title: 'Building the mod' });
    expect(describeCall('search_game', { query: 'item properties' })).toMatchObject({ title: 'Looking for item properties in the game' });
    expect(describeCall('read_game', { path: 'net.minecraft.world.item.Item.Properties' })).toMatchObject({ title: 'Reading Item.Properties from the game' });
    expect(describeCall('read_game', { path: 'net/minecraft/world/item/Item$Properties.class' })).toMatchObject({ title: 'Reading Item.Properties from the game' });
    expect(describeCall('read_game', { path: 'assets/minecraft/items/stick.json' })).toMatchObject({ title: 'Reading stick.json from the game' });
  });
});

/** An answer as Anthropic gives one. */
const usage = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50, cache_creation_input_tokens: 10 };
function answer(content: object[], stop?: string, broken: string[] = []): Answer {
  const stop_reason = stop ?? (content.some((block) => (block as { type: string }).type === 'tool_use') ? 'tool_use' : 'end_turn');
  return { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'stand-in', content, stop_reason, stop_details: null, usage } as never, broken: new Set(broken) };
}
const call = (id: string, name: string, input: object = {}) => ({ type: 'tool_use', id, name, input });
const words = (text: string) => ({ type: 'text', text });
const thought = (thinking: string) => ({ type: 'thinking', thinking, signature: 'sig' });

type Turn = (question: Question, listener: Listener) => Answer | Promise<Answer>;
/** A model that answers what it is told to, turn after turn, and keeps what it was asked. */
function scripted(...turns: Turn[]): Model & { asked: Question[] } {
  const asked: Question[] = [];
  return {
    asked,
    ask: async (question, listener) => {
      // The loop adds to the same list, so what was asked is kept as it was at the time.
      asked.push(structuredClone(question));
      const turn = turns[Math.min(asked.length, turns.length) - 1]!;
      return turn(question, listener);
    },
  };
}

function start(folder: string, model: Model, more: Partial<Parameters<typeof work>[0]> = {}) {
  const run: StudioRun = {
    id: 'run-1', projectId: 'ruby-1a2b3c', prompt: 'Add a ruby.', model: 'stand-in', state: 'running', started: Date.now(), steps: [], answer: '',
    usage: { turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const events: StudioRunEvent[] = [];
  const stop = new AbortController();
  const done = work({
    run, model, bench: bench(folder), guide: 'A guide for this kind of project.', facts: ['Name: Ruby', 'Mod id: ruby'], earlier: [], signal: stop.signal,
    emit: (event) => events.push(structuredClone(event)),
    ...more,
  });
  return { run, events, stop, done };
}
/** What the model was told about its calls in the turn before. */
const results = (question: Question) => (question.messages.at(-1)!.content as { tool_use_id: string; content: { text: string }[]; is_error?: boolean }[])
  .map((result) => ({ id: result.tool_use_id, text: result.content[0]!.text, failed: result.is_error === true }));

describe('the loop', () => {
  it('writes, builds, tries the mod and ends with what the AI says, telling how it goes', async () => {
    const file = 'src/main/java/studio/ruby/Ruby.java';
    const model = scripted(
      (_question, listener) => {
        listener.onCall({ id: 'c1', name: 'write_file', input: {}, whole: false });
        listener.onCall({ id: 'c1', name: 'write_file', input: { path: file }, whole: false });
        return answer([thought('The project is empty, so I start with the item.'), call('c1', 'write_file', { path: file, content: 'class Ruby {}\n' }), call('c2', 'build')]);
      },
      () => answer([words('It builds. Now the game.'), call('c3', 'test_in_game')]),
      (_question, listener) => {
        listener.onText('A ruby is in');
        listener.onText('A ruby is in the game now.');
        return answer([words('A ruby is in the game now.')]);
      },
    );
    const { run, events, done } = start(dir, model, { earlier: [{ prompt: 'Start the mod.', answer: 'It is started.', state: 'done' }, { prompt: 'Add a sword.', answer: '', state: 'failed' }] });
    await done;

    expect(await readFile(join(dir, file), 'utf8')).toBe('class Ruby {}\n');
    expect(run).toMatchObject({ state: 'done', answer: 'A ruby is in the game now.', usage: { turns: 3, input: 300, output: 60, cacheRead: 150, cacheWrite: 30 } });
    expect(run.error).toBeUndefined();
    expect(run.ended).toBeGreaterThanOrEqual(run.started);
    expect(run.steps.map((step) => [step.tool, step.title, step.state, step.result])).toEqual([
      ['write_file', `Writing ${file}`, 'done', '2 lines'],
      ['note', 'The project is empty, so I start with the item.', 'done', undefined],
      ['build', 'Building the mod', 'done', 'It built'],
      ['note', 'It builds. Now the game.', 'done', undefined],
      ['test_in_game', 'Trying the mod in the game', 'done', 'The mod loaded'],
    ]);
    expect(run.steps[2]).toMatchObject({ build: built });
    expect(run.steps[4]).toMatchObject({ build: built, outcome: 'loaded', file: undefined });
    expect(new Set(run.steps.map((step) => step.id)).size).toBe(5);

    // The model is told what the project is, what was asked before and what is asked now, after the same instructions every time.
    const [first, second, third] = model.asked;
    expect(first!.system).toBe(`${SYSTEM}\n\nA guide for this kind of project.`);
    expect(third!.system).toBe(first!.system);
    const brief = first!.messages[0]!.content as string;
    expect(first!.messages).toHaveLength(1);
    for (const part of ['Name: Ruby', 'Mod id: ruby', 'The project has no files yet.', 'The player asked: Start the mod.', 'You answered: It is started.', "That run didn't finish", '<request>\nAdd a ruby.\n</request>']) {
      expect(brief).toContain(part);
    }
    // Both calls of a turn are answered in one message, each by its id.
    expect(second!.messages.map((message) => message.role)).toEqual(['user', 'assistant', 'user']);
    expect(results(second!)).toEqual([{ id: 'c1', text: `Wrote ${file}, 2 lines.`, failed: false }, { id: 'c2', text: expect.stringContaining('It built in 1.5 s'), failed: false }]);
    expect((second!.messages[1]!.content as object[]).map((block) => (block as { type: string }).type)).toEqual(['thinking', 'tool_use', 'tool_use']);
    expect(results(third!)).toEqual([{ id: 'c3', text: expect.stringContaining('loaded'), failed: false }]);

    // Whoever listens hears it start and end, every step as it starts and ends, and what the AI says.
    expect(events.every((event) => event.runId === 'run-1' && event.projectId === 'ruby-1a2b3c')).toBe(true);
    expect(events[0]).toMatchObject({ type: 'run', run: { state: 'running', steps: [] } });
    expect(events.at(-1)).toMatchObject({ type: 'run', run: { state: 'done', answer: 'A ruby is in the game now.' } });
    const steps = events.flatMap((event) => (event.type === 'step' ? [[event.step.title, event.step.state]] : []));
    expect(steps.slice(0, 3)).toEqual([[`Writing ${file}`, 'running'], ['The project is empty, so I start with the item.', 'done'], [`Writing ${file}`, 'done']]);
    expect(steps).toContainEqual(['Trying the mod in the game', 'running']);
    const said = events.flatMap((event) => (event.type === 'text' ? [event.text] : []));
    expect(said.at(-1)).toBe('A ruby is in the game now.');
    expect(said.filter(Boolean)[0]).toBe('A ruby is in');
    expect(events.filter((event) => event.type === 'usage')).toHaveLength(3);

    // The window keeps the run by taking each event into it. Before the last one arrives, that is already all of the run but its end.
    const begun = (events[0] as Extract<StudioRunEvent, { type: 'run' }>).run;
    const followed = events.slice(1, -1).reduce(runWith, begun);
    expect(followed.steps).toEqual(run.steps);
    expect(followed.usage).toEqual(run.usage);
    expect(begun.steps).toEqual([]);
    expect(runWith(followed, events.at(-1)!)).toEqual(run);
    // What is being said isn't part of the run yet, and an event of another run is none of this one's business.
    expect(runWith(followed, { ...events[0]!, type: 'text', text: 'Hello' })).toBe(followed);
    expect(runWith(followed, { ...events[0]!, runId: 'run-0', type: 'usage', usage: begun.usage })).toBe(followed);
  });

  it('tells the AI what went wrong with a call instead of ending, so it can do something else', async () => {
    const model = scripted(
      () => answer([
        call('c1', 'read_file', { path: '../../etc/passwd' }),
        call('c2', 'write_file', { path: 'src/A.java', content: 'half a fi' }),
        call('c3', 'shell', { command: 'rm -rf ~' }),
        call('c4', 'build'),
      ], undefined, ['c2']),
      () => answer([words('Done.')]),
    );
    const failing: StudioBuild = { ok: false, problems: [{ file: 'src/A.java', line: 3, error: true, text: 'Syntax error' }], seconds: 0.4 };
    const { run, done } = start(dir, model, { bench: bench(dir, { build: async () => failing }) });
    await done;
    expect(results(model.asked[1]!)).toEqual([
      { id: 'c1', text: expect.stringContaining("isn't a path inside the project"), failed: true },
      { id: 'c2', text: expect.stringContaining('INVALID_JSON'), failed: true },
      { id: 'c3', text: expect.stringContaining('There is no tool called shell'), failed: true },
      { id: 'c4', text: expect.stringContaining('src/A.java:3: error: Syntax error'), failed: true },
    ]);
    // A call that didn't arrive whole isn't carried out, not even the part that did arrive.
    expect(await exists(join(dir, 'src/A.java'))).toBe(false);
    expect(run.steps.map((step) => [step.tool, step.state, step.result])).toEqual([
      ['read_file', 'failed', expect.stringContaining("isn't a path inside the project")],
      ['write_file', 'failed', "Didn't arrive whole"],
      ['note', 'failed', 'No such tool'],
      ['build', 'failed', '1 mistake'],
    ]);
    expect(run.state).toBe('done');
  });

  it('asks again when an answer does not arrive whole, and gives up when that keeps happening', async () => {
    let fails = 1;
    const flaky: Turn = (_question, listener) => {
      if (fails-- > 0) {
        listener.onCall({ id: 'c1', name: 'build', input: {}, whole: true });
        throw new CutOff("The AI's answer broke off on the way.");
      }
      return answer([words('Here I am.')]);
    };
    const once = start(dir, scripted(flaky));
    await once.done;
    expect(once.run).toMatchObject({ state: 'done', answer: 'Here I am.', usage: { turns: 1 } });
    expect(once.run.steps).toMatchObject([{ tool: 'build', state: 'failed', result: "Didn't arrive whole" }]);

    fails = Infinity;
    const model = scripted(flaky);
    const always = start(dir, model);
    await always.done;
    expect(always.run).toMatchObject({ state: 'failed', error: "The AI's answer broke off on the way.", answer: '' });
    expect(model.asked).toHaveLength(3);
    expect(always.events.at(-1)).toMatchObject({ type: 'run', run: { state: 'failed' } });
  });

  it('ends as failed with what a person can do about it when Anthropic says no', async () => {
    const model = scripted(() => {
      throw new Error("Anthropic didn't accept the API key. Check it at console.anthropic.com, or add a new one.");
    });
    const { run, done } = start(dir, model);
    await done;
    expect(run).toMatchObject({ state: 'failed', error: expect.stringContaining("didn't accept the API key") });
    expect(model.asked).toHaveLength(1);
  });

  it('stops in the middle of a step when it is told to, and says so', async () => {
    const model = scripted(() => answer([call('c1', 'build'), call('c2', 'test_in_game')]));
    const waits = bench(dir, { build: (signal) => new Promise((_, fail) => signal.addEventListener('abort', () => fail(signal.reason as Error))) });
    const { run, events, stop, done } = start(dir, model, { bench: waits });
    await expect.poll(() => run.steps[0]?.state).toBe('running');
    stop.abort(new Error('Stopped'));
    await done;
    expect(run).toMatchObject({ state: 'stopped', error: expect.stringContaining('Stopped before it was done') });
    expect(run.steps.every((step) => step.state === 'failed' && step.result === 'Stopped')).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: 'run', run: { state: 'stopped' } });
    expect(model.asked).toHaveLength(1);
  });

  it('carries on with the model Anthropic passed the request on to, and ends when that one declines too', async () => {
    const hop = { type: 'fallback', from: { model: 'stand-in' }, to: { model: 'claude-opus-4-8' } };
    const model = scripted(
      (_question, listener) => {
        listener.onCall({ id: 'old', name: 'build', input: {}, whole: true });
        return answer([thought('first thoughts'), words('Let me see.'), call('old', 'build'), hop, thought('second thoughts'), call('new', 'list_files')]);
      },
      () => ({ ...answer([words('I would rather not.')], 'refusal'), message: { ...answer([], 'refusal').message, stop_details: { type: 'refusal', category: 'cyber', explanation: null } } as never }),
    );
    const { run, done } = start(dir, model);
    await done;
    // Only what came after the handover is carried out and sent back whole. Of what came before, only the words.
    expect(results(model.asked[1]!)).toEqual([{ id: 'new', text: 'The project has no files yet.', failed: false }]);
    expect((model.asked[1]!.messages[1]!.content as { type: string }[]).map((block) => block.type)).toEqual(['text', 'fallback', 'thinking', 'tool_use']);
    expect(run.steps.filter((step) => step.tool === 'build')).toMatchObject([{ state: 'failed', result: 'Not carried out' }]);
    expect(run).toMatchObject({ state: 'failed', model: 'claude-opus-4-8', error: expect.stringContaining("Anthropic's safeguards stopped this request because it looked like") });
  });

  it('carries nothing out of an answer that ran out of room, and tells the AI to send less', async () => {
    const model = scripted(
      () => answer([call('c1', 'write_file', { path: 'src/A.java', content: 'class A {' }), call('c2', 'write_file', { path: 'src/B.java' })], 'max_tokens'),
      () => answer([words('In parts, then.')], 'max_tokens'),
    );
    const { run, done } = start(dir, model);
    await done;
    expect(results(model.asked[1]!)).toEqual([{ id: 'c1', text: expect.stringContaining('CUT_OFF'), failed: true }, { id: 'c2', text: expect.stringContaining('CUT_OFF'), failed: true }]);
    expect(await exists(join(dir, 'src'))).toBe(false);
    // Words that were cut short are still what it had to say.
    expect(run).toMatchObject({ state: 'done', answer: 'In parts, then.' });

    const silent = start(dir, scripted(() => answer([thought('…')], 'max_tokens')));
    await silent.done;
    expect(silent.run).toMatchObject({ state: 'failed', error: expect.stringContaining('ran out of room') });
  });

  it('starts the game only so often for one request, and does not go on for ever', async () => {
    let tests = 0;
    const counting = bench(dir, { test: async () => (tests++, { build: built, outcome: 'crashed', log: [{ time: '12:00:00', level: 'ERROR', text: 'Mixin apply failed' }] }) });
    const eager = scripted(() => answer([call(`c${Math.random()}`, 'test_in_game')]));
    const { run, done } = start(dir, eager, { bench: counting });
    await done;
    expect(tests).toBe(TRIES);
    expect(results(eager.asked[1]!)[0]).toMatchObject({ failed: true, text: expect.stringContaining('12:00:00 ERROR Mixin apply failed') });
    expect(results(eager.asked[TRIES + 1]!)[0]).toMatchObject({ failed: true, text: expect.stringContaining(`started ${TRIES} times`) });
    expect(eager.asked).toHaveLength(TURNS);
    expect(run).toMatchObject({ state: 'failed', error: expect.stringContaining(`wasn't done after ${TURNS} rounds`), usage: { turns: TURNS } });
    expect(run.steps.filter((step) => step.outcome === 'crashed')).toHaveLength(TRIES);
  });

  it('tests in a world only so often, and is told once when its rounds run out', async () => {
    let worlds = 0;
    const counting = bench(dir, { worldTest: async () => (worlds++, { build: built, outcome: 'failed', tests: [{ name: 'a', ok: false, required: true }], problems: [], log: [] }) });
    const eager = scripted(() => answer([call(`c${Math.random()}`, 'test_in_world')]));
    await start(dir, eager, { bench: counting }).done;
    expect(worlds).toBe(WORLD_TRIES);
    expect(results(eager.asked[WORLD_TRIES + 1]!)[0]).toMatchObject({ failed: true, text: expect.stringContaining(`tested in a world ${WORLD_TRIES} times`) });
    // Eight rounds before the end it is told to write down where it is, and only then.
    const told = eager.asked.at(-1)!.messages.flatMap((message) => (Array.isArray(message.content) ? message.content : [])).filter((block) => block.type === 'text' && block.text.includes('rounds left'));
    expect(told).toEqual([expect.objectContaining({ text: expect.stringContaining(`You have 8 rounds left in this request.`) })]);
    expect((told[0] as { text: string }).text).toContain(NOTES);
  });

  it("is shown its own notes from earlier requests at the start, and can search the project's files", async () => {
    await mkdir(join(dir, 'src/main/java/studio/ruby'), { recursive: true });
    await writeFile(join(dir, 'src/main/java/studio/ruby/Ruby.java'), 'package studio.ruby;\npublic class Ruby {\n    static final String GEM = "ruby_gem";\n}\n');
    await writeFile(join(dir, 'src/main/java/studio/ruby/Other.java'), 'class Other { String id = "RUBY_GEM"; }\n');
    await writeFile(join(dir, 'project.json'), '{ "note": "ruby_gem" }');
    const without = scripted(() => answer([words('Done.')]));
    await start(dir, without).done;
    expect(without.asked[0]!.messages[0]!.content).not.toContain('<notes>');

    await writeFile(join(dir, NOTES), 'The gem is ruby:ruby_gem. The crusher is not done.\n');
    const model = scripted(() => answer([words('Done.')]));
    await start(dir, model).done;
    const first = model.asked[0]!.messages[0]!.content as string;
    expect(first).toContain('<notes>');
    expect(first).toContain('The crusher is not done.');
    expect(first.indexOf('<notes>')).toBeLessThan(first.indexOf('<request>'));
    expect(SYSTEM).toContain(NOTES);

    const at = bench(dir);
    const found = await runTool('search_files', { text: 'Ruby_Gem' }, at, never);
    expect(found.text.split('\n')).toEqual([
      'NOTES.md:1: The gem is ruby:ruby_gem. The crusher is not done.',
      'src/main/java/studio/ruby/Other.java:1: class Other { String id = "RUBY_GEM"; }',
      'src/main/java/studio/ruby/Ruby.java:3: static final String GEM = "ruby_gem";',
    ]);
    expect(found.result).toBe('3 lines');
    expect((await runTool('search_files', { text: 'ruby_gem', under: 'src/main/java/studio/ruby/Ruby.java' }, at, never)).result).toBe('1 line');
    expect(await runTool('search_files', { text: 'emerald', under: 'src/' }, at, never)).toMatchObject({ result: 'Nothing found', text: expect.stringContaining('under src') });
    expect(await runTool('search_files', { text: '  ' }, at, never)).toMatchObject({ failed: true });
    expect(describeCall('search_files', { text: 'ruby_gem' })).toMatchObject({ title: "Looking for ruby_gem in the mod's files" });
  });
});
