import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exists } from '../src/main/core/files';
import { paths, setRoot } from '../src/main/core/paths';
import { build, cannotBuild, compilerJava, readProblems, scaffold, withNested } from '../src/main/core/studio/fabric';
import { excerpt, judge } from '../src/main/core/studio/judge';
import { createProject, deleteProject, fileName, getProject, install, listProjects, markBuilt, modIdFor } from '../src/main/core/studio/projects';
import { openZip, writeZip } from '../src/main/core/zip';
import type { Instance, LogLine } from '../src/shared/types';
import { bringCompiler, kit, makeJar, standIns, writeFiles } from './studio-kit';

const instance = (more: Partial<Instance> = {}): Instance => ({
  id: 'petal-creek-1a2b3c', name: 'Petal Creek', scene: 'meadow', mc: '26.1', loader: 'fabric', ram: 4, java: 'auto', window: 'default',
  jvmArgs: '', gameArgs: '', created: 1, playtime: 0, ...more,
});
const line = (text: string, level: LogLine['level'] = 'INFO'): LogLine => ({ time: '12:00:00', level, text });
const java = await kit();
/** The loader's own classes, which every mod is built against. */
const made = java && (await standIns(java));
let dir: string;

beforeEach(async () => {
  // With a space in it, as the folder that programs keep their data in has on a Mac.
  dir = await mkdtemp(join(tmpdir(), 'xl studio-'));
  await setRoot(dir);
  await bringCompiler();
});
afterEach(() => rm(dir, { recursive: true, force: true }));
afterAll(async () => void (made && (await rm(made.dir, { recursive: true, force: true }))));

describe('what a mod is called', () => {
  it('becomes an id the game takes: lower case letters, digits and underscores', () => {
    expect(modIdFor('Ruby Mod')).toBe('ruby_mod');
    expect(modIdFor("  Ada's Rubies & Gems!  ")).toBe('ada_s_rubies_gems');
    expect(modIdFor('Überöl')).toBe('uberol');
    expect(modIdFor('x'.repeat(100))).toHaveLength(48);
  });

  it('starts with a letter, is at least two long, and is no word of Java', () => {
    expect(modIdFor('3D Ores')).toBe('mod_3d_ores');
    expect(modIdFor('紅玉')).toBe('mod');
    expect(modIdFor('Q')).toBe('q_mod');
    expect(modIdFor('New')).toBe('new_mod');
    expect(modIdFor('class')).toBe('class_mod');
    expect(modIdFor('Record')).toBe('record');
  });
});

describe('what Studio can build for', () => {
  it('is Fabric on Minecraft 26.1 and newer so far, and says so for anything else', () => {
    expect(cannotBuild(instance())).toBeUndefined();
    for (const mc of ['26.1.2', '26.2', '26.2-snapshot-3', '26.1-pre-1', '27.1']) expect(cannotBuild(instance({ mc }))).toBeUndefined();
    for (const mc of ['1.21.11', '1.7.10', '25w45a', '1.21.11-pre1', 'b1.7.3']) {
      expect(cannotBuild(instance({ mc }))).toBe(`Studio makes mods for Minecraft 26.1 and newer so far, and Petal Creek is on ${mc}.`);
    }
    expect(cannotBuild(instance({ loader: 'neoforge' }))).toBe('Studio makes mods for Fabric so far, and Petal Creek uses NeoForge.');
    expect(cannotBuild(instance({ loader: 'vanilla' }))).toBe('Studio makes mods for Fabric so far, and Petal Creek has no mod loader.');
  });
});

describe('a project', () => {
  it('starts as a mod that does nothing, laid out the way mod projects are', async () => {
    const project = await createProject({ name: ' Ruby Mod ', instanceId: 'ignored' }, instance());
    expect(project).toMatchObject({ name: 'Ruby Mod', kind: 'mod', modId: 'ruby_mod', instanceId: 'petal-creek-1a2b3c' });
    expect(project.id).toMatch(/^ruby-mod-[0-9a-f]{6}$/);
    expect(project.folder).toBe(join(paths.studio, project.id));
    const about = JSON.parse(await readFile(join(project.folder, 'src/main/resources/fabric.mod.json'), 'utf8')) as object;
    expect(about).toMatchObject({ schemaVersion: 1, id: 'ruby_mod', name: 'Ruby Mod', entrypoints: { main: ['studio.ruby_mod.RubyMod'] } });
    const code = await readFile(join(project.folder, 'src/main/java/studio/ruby_mod/RubyMod.java'), 'utf8');
    expect(code).toContain('package studio.ruby_mod;');
    expect(code).toContain('public class RubyMod implements ModInitializer');
    expect(await exists(join(project.folder, 'src/main/resources/assets/ruby_mod/lang/en_us.json'))).toBe(true);
  });

  it('is not started for an instance it could not be built for, or without a name', async () => {
    await expect(createProject({ name: 'Ruby', instanceId: 'x' }, instance({ mc: '1.21.4' }))).rejects.toThrow('26.1 and newer');
    await expect(createProject({ name: '   ', instanceId: 'x' }, instance())).rejects.toThrow('Give it a name.');
    await expect(createProject({ name: 'Ruby', instanceId: 'x', kind: 'world' as never }, instance())).rejects.toThrow("can't make a world yet");
    expect(await listProjects()).toEqual([]);
    expect(await exists(paths.studio)).toBe(false);
  });

  it('is found again by its id, with where it is now and not where it was saved', async () => {
    const first = await createProject({ name: 'Ruby', instanceId: 'x' }, instance());
    await new Promise((go) => setTimeout(go, 5));
    const second = await createProject({ name: 'Ruby', instanceId: 'x' }, instance());
    expect(second.id).not.toBe(first.id);
    expect((await listProjects()).map((p) => p.id)).toEqual([second.id, first.id]);
    expect(await getProject(first.id)).toEqual(first);
    expect(await readFile(join(first.folder, 'project.json'), 'utf8')).not.toContain('folder');
    for (const id of ['nope', '', '../x', undefined as never]) await expect(getProject(id)).rejects.toThrow('no longer exists');

    expect((await markBuilt(first.id, true)).built).toMatchObject({ ok: true });
    expect((await getProject(first.id)).built?.ok).toBe(true);
    await deleteProject(first.id);
    expect((await listProjects()).map((p) => p.id)).toEqual([second.id]);
  });

  it('goes into an instance under one name, in place of the build before, and switched on', async () => {
    const mods = join(dir, 'mods');
    await mkdir(mods);
    const [first, second] = [join(dir, 'a.jar'), join(dir, 'b.jar')];
    await writeFile(first, 'first');
    await writeFile(second, 'second');
    expect(fileName({ modId: 'ruby_mod' })).toBe('ruby_mod-studio.jar');
    expect(await install(first, mods, { modId: 'ruby_mod' })).toBe('ruby_mod-studio.jar');
    await writeFile(join(mods, 'ruby_mod-studio.jar.disabled'), 'switched off');
    await install(second, mods, { modId: 'ruby_mod' });
    expect(await readdir(mods)).toEqual(['ruby_mod-studio.jar']);
    expect(await readFile(join(mods, 'ruby_mod-studio.jar'), 'utf8')).toBe('second');
  });
});

describe('what the compiler says', () => {
  it('is read as a file inside the project, a line and what is wrong there', () => {
    const output = [
      `${join(dir, 'p', 'src/main/java/studio/ruby/Ruby.java')}:5: error: The constructor Item(String) is not visible`,
      '\tItem x = new Item("x");',
      '\t         ^^^^^^^^^^^^^',
      `${join(dir, 'p', 'src/main/java/studio/ruby/Ruby.java')}:9: warning: The value of the local variable s is not used`,
      '/somewhere/else/Other.java:2: error: Syntax error, insert ";" to complete Statement: 3',
      '3 problems (2 errors, 1 warning)',
    ].join('\n');
    expect(readProblems(output, join(dir, 'p'))).toEqual([
      { file: 'src/main/java/studio/ruby/Ruby.java', line: 5, error: true, text: 'The constructor Item(String) is not visible' },
      { file: 'src/main/java/studio/ruby/Ruby.java', line: 9, error: false, text: 'The value of the local variable s is not used' },
      { file: '/somewhere/else/Other.java', line: 2, error: true, text: 'Syntax error, insert ";" to complete Statement: 3' },
    ]);
    expect(readProblems('C:/Users/Ada/p/src/Ruby.java:12: error: x cannot be resolved', dir)[0]).toMatchObject({ line: 12, text: 'x cannot be resolved' });
    expect(readProblems('', dir)).toEqual([]);
  });
});

describe('the Java that compiles', () => {
  it('is another one of this computer when the game\'s own can\'t, and still compiles against the game\'s', async (context) => {
    if (!java) return context.skip();
    // A Java that was trimmed down: it is there, but asking it for its parts gets no answer.
    const home = join(dir, 'trimmed');
    await writeFiles(home, { 'bin/java': '', 'lib/jrt-fs.jar': '' });
    const trimmed = join(home, 'bin', 'java');
    expect(await compilerJava(java.java, [])).toEqual({ java: java.java });
    expect(await compilerJava(trimmed, [{ path: join(dir, 'gone', 'bin', 'java'), major: 25 }, { path: java.java, major: java.major }])).toEqual({ java: java.java, system: home });
    await expect(compilerJava(trimmed, [])).rejects.toThrow('Install a JDK');
    await expect(compilerJava(trimmed, [{ path: java.java, major: 8 }])).rejects.toThrow('Install a JDK');
  });
});

describe('building', () => {
  const setup = async () => {
    const project = await createProject({ name: 'Ruby Mod', instanceId: 'x' }, instance());
    return { project, input: { project, dir: project.folder, java: java!.java, javaMajor: java!.major, classpath: [made!.api], mods: [] as string[], others: [] } };
  };

  it('turns what a new project starts with into a mod file', async (context) => {
    if (!java) return context.skip();
    const { input } = await setup();
    const built = await build(input);
    expect(built.problems).toEqual([]);
    expect(built.jar).toBe(join(input.dir, 'build', 'ruby_mod.jar'));
    const zip = await openZip(built.jar!);
    expect(zip.names.sort()).toEqual([
      'META-INF/MANIFEST.MF', 'assets/ruby_mod/lang/en_us.json', 'fabric.mod.json', 'studio/ruby_mod/RubyMod.class',
    ]);
    // What Java starts a class file with.
    expect((await zip.read('studio/ruby_mod/RubyMod.class')).subarray(0, 4).toString('hex')).toBe('cafebabe');
    zip.close();
  });

  it('says where the mistakes are, and makes no file', async (context) => {
    if (!java) return context.skip();
    const { input } = await setup();
    const file = 'src/main/java/studio/ruby_mod/RubyMod.java';
    const code = await readFile(join(input.dir, file), 'utf8');
    await writeFile(join(input.dir, file), code.replace('LOGGER.info("ruby_mod is ready");', 'LOGGER.info(42);\n        missing();'));
    const built = await build(input);
    expect(built.jar).toBeUndefined();
    expect(built.problems).toEqual([
      { file, line: 13, error: true, text: 'The method info(String) in the type Logger is not applicable for the arguments (int)' },
      { file, line: 14, error: true, text: 'The method missing() is undefined for the type RubyMod' },
    ]);
    expect(await exists(join(input.dir, 'build', 'ruby_mod.jar'))).toBe(false);

    await writeFile(join(input.dir, file), code);
    expect((await build(input)).jar).toBeDefined();
  });

  it('takes code for the game\'s window from its own place, and newer Java as it is written today', async (context) => {
    if (!java) return context.skip();
    const { input } = await setup();
    await writeFiles(input.dir, {
      'src/client/java/studio/ruby_mod/client/Shine.java': `package studio.ruby_mod.client;
import studio.ruby_mod.RubyMod;
public class Shine {
    record Gem(String name, int carats) {}
    public static String describe(Object thing) {
        return switch (thing) {
            case Gem(String name, int carats) when carats > 1 -> name + " of " + RubyMod.MOD_ID;
            default -> "plain";
        };
    }
}
`,
      'src/client/resources/assets/ruby_mod/textures/item/ruby.txt': 'red',
    });
    const built = await build(input);
    expect(built.problems).toEqual([]);
    const zip = await openZip(built.jar!);
    expect(zip.names).toEqual(expect.arrayContaining(['studio/ruby_mod/client/Shine.class', 'studio/ruby_mod/client/Shine$Gem.class', 'assets/ruby_mod/textures/item/ruby.txt']));
    zip.close();
  });

  it('finds what the other mods of the instance offer, also in the mods they carry inside', async (context) => {
    if (!java) return context.skip();
    const { input } = await setup();
    const inner = await makeJar(java, join(dir, 'gems'), 'gems', { 'gems/Gems.java': 'package gems;\npublic class Gems { public static String cut(String gem) { return gem; } }\n' });
    const deeper = join(dir, 'deeper.jar');
    await writeZip(deeper, [
      { name: 'fabric.mod.json', data: () => Buffer.from(JSON.stringify({ id: 'deeper', jars: [{ file: 'META-INF/jars/gems-1.0.jar' }] })) },
      { name: 'META-INF/jars/gems-1.0.jar', data: () => readFile(inner) },
    ]);
    const outer = join(dir, 'mods', 'outer api.jar');
    await mkdir(join(dir, 'mods'));
    await writeZip(outer, [
      { name: 'fabric.mod.json', data: () => Buffer.from(JSON.stringify({ id: 'outer', jars: [{ file: 'META-INF/jars/deeper.jar' }, { file: 'META-INF/jars/missing.jar' }] })) },
      { name: 'META-INF/jars/deeper.jar', data: () => readFile(deeper) },
    ]);
    const file = 'src/main/java/studio/ruby_mod/RubyMod.java';
    const code = await readFile(join(input.dir, file), 'utf8');
    await writeFile(join(input.dir, file), code.replace('"ruby_mod is ready"', 'gems.Gems.cut("ruby")'));

    expect((await build(input)).problems).toMatchObject([{ file, line: 13, text: 'gems cannot be resolved' }]);
    const built = await build({ ...input, mods: [outer] });
    expect(built.problems).toEqual([]);
    expect(built.jar).toBeDefined();

    // Taken out once. The next build finds them where they are.
    const all = await withNested([outer], join(paths.cache, 'studio', 'inner'));
    expect(all).toHaveLength(3);
    expect(all[0]).toBe(outer);
    const kept = new Date(1_000_000_000_000);
    await utimes(all[2]!, kept, kept);
    await withNested([outer], join(paths.cache, 'studio', 'inner'));
    expect((await import('node:fs/promises').then((fs) => fs.stat(all[2]!))).mtimeMs).toBe(kept.getTime());
  }, 30_000);

  it('opens for the compiler what the mod\'s class tweaker opens in the game', async (context) => {
    if (!java) return context.skip();
    const { input } = await setup();
    const vault = await makeJar(java, join(dir, 'vault'), 'vault', {
      'vault/Vault.java': `package vault;
public final class Vault {
    private int gems = 3;
    public final int size = 9;
    private Vault() {}
    private int count(int more) { return gems + more; }
    final void lock() {}
    private static final class Key { private Key() {} }
    static class Door { void open() {} }
}
`,
    });
    const file = 'src/main/java/studio/ruby_mod/RubyMod.java';
    const code = await readFile(join(input.dir, file), 'utf8');
    await writeFile(join(input.dir, file), code.replace('LOGGER.info("ruby_mod is ready");', `vault.Vault v = new vault.Vault();
        v.gems = v.count(1);
        v.size = 10;
        Object key = new vault.Vault.Key();
        new vault.Vault.Door() { @Override protected void open() {} };
        LOGGER.info("ruby_mod is ready " + key);`));
    const mods = [vault];
    expect((await build({ ...input, mods })).problems.filter((p) => p.error).length).toBeGreaterThan(3);

    const about = 'src/main/resources/fabric.mod.json';
    await writeFile(join(input.dir, about), JSON.stringify({ ...JSON.parse(await readFile(join(input.dir, about), 'utf8')), accessWidener: 'ruby_mod.classtweaker' }));
    const tweaker = 'src/main/resources/ruby_mod.classtweaker';
    await writeFile(join(input.dir, tweaker), `classTweaker v1 official
# What the mod needs of the vault.
accessible field vault/Vault gems I
mutable field vault/Vault size I
accessible method vault/Vault <init> ()V
accessible\tmethod\tvault/Vault\tcount\t(I)I   # tabs work too
accessible class vault/Vault$Key
accessible method vault/Vault$Key <init> ()V
extendable method vault/Vault$Door open ()V
transitive-accessible method vault/Vault$Door <init> ()V
inject-interface vault/Vault java/lang/Runnable
`);
    const built = await build({ ...input, mods });
    expect(built.problems).toEqual([]);
    expect(built.jar).toBeDefined();
    // The opened classes are for the compiler only, and the jar they came from is as it was.
    const zip = await openZip(built.jar!);
    expect(zip.names.filter((name) => name.startsWith('vault/'))).toEqual([]);
    expect(zip.names).toContain('ruby_mod.classtweaker');
    zip.close();
    expect(await exists(join(input.dir, 'build', 'widened', 'vault', 'Vault$Key.class'))).toBe(true);

    // What a line gets wrong is said with its line, and what it names that isn't there is remarked on.
    await writeFile(join(input.dir, tweaker), `classTweaker v1 official
accessible field vault/Vault gems I
mutable field vault/Vault size I
accessible method vault/Vault <init> ()V
accessible method vault/Vault count (I)I
accessible class vault/Vault$Key
accessible method vault/Vault$Key <init> ()V
extendable method vault/Vault$Door open ()V
accessible method vault/Vault$Door <init> ()V
accessible method vault/Vault count (J)I
accessible class vault/Nothing
accessible field vault.Vault gems I
mutable method vault/Vault count (I)I
accessible method vault/Vault count
`);
    const remarked = await build({ ...input, mods });
    expect(remarked.jar).toBeUndefined();
    expect(remarked.problems).toEqual([
      { file: tweaker, line: 12, error: true, text: expect.stringContaining('named with slashes') },
      { file: tweaker, line: 13, error: true, text: expect.stringContaining('Only a field can be made mutable') },
      { file: tweaker, line: 14, error: true, text: expect.stringContaining('<class> <name> <descriptor>') },
      { file: tweaker, line: 10, error: false, text: expect.stringContaining('no such member') },
      { file: tweaker, line: 11, error: false, text: expect.stringContaining('no class vault/Nothing') },
    ]);
    await writeFile(join(input.dir, tweaker), 'accessible class vault/Vault\n');
    expect((await build({ ...input, mods })).problems[0]).toMatchObject({ file: tweaker, line: 1, error: true, text: expect.stringContaining('classTweaker v1 official') });

    // Without a tweaker the opened classes are gone again, so nothing stale is compiled against.
    await writeFile(join(input.dir, about), JSON.stringify({ ...JSON.parse(await readFile(join(input.dir, about), 'utf8')), accessWidener: undefined }));
    expect((await build({ ...input, mods })).jar).toBeUndefined();
    expect(await exists(join(input.dir, 'build', 'widened'))).toBe(false);
  }, 30_000);

  it('packs a mod that has no code, without a compiler', async () => {
    const project = await createProject({ name: 'Ruby Mod', instanceId: 'x' }, instance());
    await rm(join(project.folder, 'src/main/java'), { recursive: true });
    await writeFiles(project.folder, { 'src/main/resources/data/ruby_mod/recipe/ruby.json': '{}' });
    const built = await build({ project, dir: project.folder, java: join(dir, 'no', 'java'), javaMajor: 25, classpath: [], mods: [], others: [] });
    expect(built.problems).toEqual([]);
    const zip = await openZip(built.jar!);
    expect(zip.names.sort()).toEqual(['META-INF/MANIFEST.MF', 'assets/ruby_mod/lang/en_us.json', 'data/ruby_mod/recipe/ruby.json', 'fabric.mod.json']);
    zip.close();
  });

  it('wants the file that tells the game about the mod to be there, to be readable and to keep the id', async () => {
    const project = await createProject({ name: 'Ruby Mod', instanceId: 'x' }, instance());
    await rm(join(project.folder, 'src/main/java'), { recursive: true });
    const input = { project, dir: project.folder, java: '', javaMajor: 25, classpath: [], mods: [], others: [] };
    const about = join(project.folder, 'src/main/resources/fabric.mod.json');
    await writeFile(about, JSON.stringify({ id: 'emerald_mod' }));
    expect(await build(input)).toEqual({ problems: [expect.objectContaining({ file: 'src/main/resources/fabric.mod.json', error: true, text: expect.stringContaining('has to stay "ruby_mod"') })] });
    await writeFile(about, '{ "id": ');
    expect((await build(input)).problems).toMatchObject([{ error: true, text: expect.stringContaining("isn't valid JSON") }]);
    await rm(about);
    expect((await build(input)).problems).toMatchObject([{ error: true, text: expect.stringContaining('is missing') }]);
  });

  it('starts every project from files that build', async (context) => {
    if (!java) return context.skip();
    for (const name of ['Q', 'New', '3D Ores', "Ada's Rubies & Gems"]) {
      const project = await createProject({ name, instanceId: 'x' }, instance());
      expect(scaffold(project).map((f) => f.path)).toContain('src/main/resources/fabric.mod.json');
      const built = await build({ project, dir: project.folder, java: java.java, javaMajor: java.major, classpath: [made!.api], mods: [], others: [] });
      expect(built.problems, name).toEqual([]);
    }
  }, 60_000);
});

describe('reading the game\'s log', () => {
  const start = [
    line('Loading Minecraft 26.1 with Fabric Loader 0.18.4'),
    line('Loading 3 mods:\n\t- fabricloader 0.18.4\n\t- minecraft 26.1\n\t- ruby_mod 0.1.0'),
  ];

  it('says nothing until the game has', () => {
    expect(judge([], 'ruby_mod')).toBeUndefined();
    expect(judge(start, 'ruby_mod')).toBeUndefined();
    expect(judge([...start, line('Reloading ResourceManager: vanilla, fabric, ruby_mod')], 'ruby_mod')).toBeUndefined();
  });

  it('knows the game got to its title screen with the mod in it', () => {
    expect(judge([...start, line('Sound engine started')], 'ruby_mod')).toBe('loaded');
    expect(judge([...start, line('Created: 1024x512x4 minecraft:textures/atlas/blocks.png-atlas')], 'ruby_mod')).toBe('loaded');
    expect(judge([...start, line('OpenAL initialized on device OpenAL Soft')], 'ruby_mod')).toBe('loaded');
  });

  it('knows a game that started without the mod, also when another mod has a longer name', () => {
    const other = [line('Loading 2 mods:\n\t- minecraft 26.1\n\t- ruby_mod_extras 1.0.0'), line('Sound engine started')];
    expect(judge(other, 'ruby_mod')).toBe('ignored');
    expect(judge(other, 'ruby_mod_extras')).toBe('loaded');
  });

  it('knows a crash, whoever says so, and before anything that came after it', () => {
    for (const text of [
      "Could not execute entrypoint stage 'main' due to errors, provided by 'ruby_mod' at 'studio.ruby_mod.RubyMod'!",
      'Incompatible mods found!',
      '---- Minecraft Crash Report ----',
      'Mixin apply failed ruby_mod.mixins.json:TitleMixin -> net.minecraft.client.gui.screens.TitleScreen',
      'net.fabricmc.loader.impl.FormattedException: Mod resolution encountered an incompatible mod set!',
    ]) {
      expect(judge([...start, line(text, 'ERROR'), line('Sound engine started')], 'ruby_mod'), text).toBe('crashed');
    }
  });

  it('shows what went wrong for a crash, and what the game remarked about the mod when it loaded', () => {
    const log = [
      ...start,
      line('Unable to load model: ruby_mod:item/ruby', 'WARN'),
      line('Something about another mod', 'WARN'),
      line('Sound engine started'),
      line("Could not execute entrypoint stage 'main'", 'ERROR'),
      line('java.lang.NullPointerException: no rubies', 'ERROR'),
    ];
    expect(excerpt(log, 'loaded', 'ruby_mod').map((l) => l.text)).toEqual(['Unable to load model: ruby_mod:item/ruby']);
    expect(excerpt(log, 'crashed', 'ruby_mod').map((l) => l.text)).toEqual(["Could not execute entrypoint stage 'main'", 'java.lang.NullPointerException: no rubies']);
    expect(excerpt(start, 'timeout', 'ruby_mod')).toEqual(start);
    const many = Array.from({ length: 200 }, (_, n) => line(`error ${n}`, 'ERROR'));
    const shown = excerpt(many, 'crashed', 'ruby_mod');
    expect(shown).toHaveLength(80);
    expect([shown[0]!.text, shown[49]!.text, shown[50]!.text, shown[79]!.text]).toEqual(['error 0', 'error 49', 'error 170', 'error 199']);
  });
});
