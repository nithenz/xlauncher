import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { StudioProject } from '../src/shared/types';
import { javaEnv } from '../src/main/core/java';
import { paths, setRoot } from '../src/main/core/paths';
import { ensureDecompiler } from '../src/main/core/studio/decompile';
import { build, canCompile, ensureCompiler } from '../src/main/core/studio/fabric';

/**
 * What the Studio tests need that isn't part of the launcher: a Java to compile with, the compiler
 * itself, and stand-ins for the loader and the game, small enough to build in a moment.
 */

/** The compiler is downloaded once and kept here, outside of what a test cleans up. */
const KEPT = resolve('node_modules/.cache/xlauncher-tests');

export interface Kit {
  java: string;
  major: number;
  /** Whether the decompiler could be fetched too. The tests that read code are skipped without it. */
  decompiler: boolean;
}

/** What a program wrote, to whichever output. Java says its version on the error output. */
function said(program: string, args: string[]): string {
  const { stdout, stderr } = spawnSync(program, args, { encoding: 'utf8', env: javaEnv() });
  return `${stdout ?? ''}${stderr ?? ''}`;
}

/** A Java of this computer that can compile, with the compiler fetched. Nothing, when either is missing: the tests that build are skipped then. */
export async function kit(): Promise<Kit | undefined> {
  const found = said(process.platform === 'win32' ? 'where' : 'which', ['java']).split(/\r?\n/)[0]?.trim();
  if (!found) return undefined;
  const java = realpathSync(found);
  const major = Number(/version "(\d+)/.exec(said(java, ['-version']))?.[1]);
  if (!(major >= 17) || !(await canCompile(java))) return undefined;
  // The compiler comes from the network the first time. Without it there is nothing to build with.
  const before = paths.root;
  let decompiler = false;
  try {
    await setRoot(KEPT);
    await ensureCompiler();
    decompiler = await ensureDecompiler().then(() => true, () => false);
  } catch {
    return undefined;
  } finally {
    if (before) await setRoot(before);
  }
  return { java, major, decompiler };
}

/** Puts the kept compiler, and the decompiler, where the launcher looks for them under the folder a test works in. */
export async function bringCompiler(): Promise<void> {
  const from = join(KEPT, 'cache', 'studio');
  for (const name of (await readdir(from).catch(() => [])).filter((file) => file.endsWith('.jar'))) {
    await mkdir(join(paths.cache, 'studio'), { recursive: true });
    await copyFile(join(from, name), join(paths.cache, 'studio', name));
  }
}

export async function writeFiles(dir: string, files: Record<string, string>): Promise<void> {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), text);
  }
}

/** Builds a jar from Java sources, with the same code that builds a mod. */
export async function makeJar(java: Kit, dir: string, name: string, sources: Record<string, string>, classpath: string[] = []): Promise<string> {
  const project: StudioProject = { id: name, name, kind: 'mod', modId: name, instanceId: '', created: 0, folder: dir };
  await writeFiles(dir, {
    'src/main/resources/fabric.mod.json': JSON.stringify({ schemaVersion: 1, id: name, version: '1.0.0' }),
    ...Object.fromEntries(Object.entries(sources).map(([path, text]) => [`src/main/java/${path}`, text])),
  });
  const built = await build({ project, dir, java: java.java, javaMajor: java.major, classpath, mods: [], others: [] });
  if (!built.jar) throw new Error(`The stand-in ${name} didn't build: ${JSON.stringify(built.problems)}`);
  return built.jar;
}

/** The stand-ins as two jars, the way a real instance has many. Built once, into a folder the caller removes when it is done. */
export async function standIns(java: Kit): Promise<{ dir: string; api: string; game: string; server: string; loader: string }> {
  const before = paths.root;
  const dir = await mkdtemp(join(tmpdir(), 'xl stand-ins-'));
  try {
    await setRoot(dir);
    await bringCompiler();
    const api = await makeJar(java, join(dir, 'api'), 'loader_api', LOADER_API);
    const game = await makeJar(java, join(dir, 'game'), 'game', GAME, [api]);
    const server = await makeJar(java, join(dir, 'server'), 'server', SERVER, [api]);
    const loader = await makeJar(java, join(dir, 'loader'), 'loader_only', LOADER_ONLY);
    return { dir, api, game, server, loader };
  } finally {
    if (before) await setRoot(before);
  }
}

/** The few things of Fabric API and the game that a test in a world and Studio's own sweep use. */
const TEST_API: Record<string, string> = {
  'net/fabricmc/fabric/api/gametest/v1/GameTest.java': `package net.fabricmc.fabric.api.gametest.v1;
import java.lang.annotation.*;
@Retention(RetentionPolicy.RUNTIME) @Target(ElementType.METHOD)
public @interface GameTest { int maxTicks() default 20; boolean required() default true; }
`,
  'net/minecraft/gametest/framework/GameTestHelper.java': `package net.minecraft.gametest.framework;
public class GameTestHelper {
    public boolean succeeded;
    public void succeed() { succeeded = true; }
    public void fail(String why) { throw new IllegalStateException(why); }
}
`,
  'net/minecraft/core/registries/BuiltInRegistries.java': `package net.minecraft.core.registries;
import java.util.LinkedHashSet;
import java.util.Set;
public class BuiltInRegistries {
    public static class Registry {
        private final Set<Object> ids = new LinkedHashSet<>();
        public Set<Object> keySet() { return ids; }
        public void register(String id) { ids.add(id); }
    }
    public static final Registry ITEM = new Registry();
    public static final Registry BLOCK = new Registry();
}
`,
};

/** The two things of the loader and the game's libraries that a new mod uses. */
const LOADER_ONLY = {
  'net/fabricmc/api/ModInitializer.java': 'package net.fabricmc.api;\npublic interface ModInitializer { void onInitialize(); }\n',
  'org/slf4j/Logger.java': 'package org.slf4j;\npublic interface Logger { void info(String text); }\n',
  'org/slf4j/LoggerFactory.java': `package org.slf4j;
public class LoggerFactory {
    public static Logger getLogger(String name) { return text -> System.out.println("[12:00:01] [main/INFO]: " + text); }
}
`,
};

/** The loader together with Fabric API, as an instance that has Fabric API among its mods offers them. */
const LOADER_API = { ...LOADER_ONLY, ...TEST_API };

/**
 * A server that does what Fabric API's game tests do, as far as the launcher can tell from outside:
 * it only runs for someone who agreed to the EULA, starts every mod, runs each method marked
 * @GameTest of the classes listed under "fabric-gametest", writes the report where it is told to,
 * and ends with the number of tests that failed.
 */
const SERVER = {
  'server/Main.java': `package server;

import java.io.File;
import java.lang.reflect.Method;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.gametest.framework.GameTestHelper;

public class Main {
    static void say(String level, String text) {
        System.out.println("[12:00:00] [Server thread/" + level + "]: " + text);
    }

    public static void main(String[] args) throws Exception {
        Path eula = Path.of("eula.txt");
        if (!Files.exists(eula) || !Files.readString(eula).contains("eula=true")) {
            say("ERROR", "You need to agree to the EULA in order to run the server.");
            System.exit(1);
        }
        if (System.getProperty("fabric-api.gametest") == null || !new File(System.getProperty("fabric.gameJarPath", "")).isFile()) {
            say("ERROR", "Started without the tests switched on, or without the game.");
            System.exit(1);
        }
        File[] jars = new File("mods").listFiles((dir, name) -> name.endsWith(".jar"));
        List<String[]> mains = new ArrayList<>();
        List<String[]> tests = new ArrayList<>();
        List<URL> urls = new ArrayList<>();
        for (File jar : jars == null ? new File[0] : jars) {
            try (ZipFile zip = new ZipFile(jar)) {
                ZipEntry about = zip.getEntry("fabric.mod.json");
                if (about == null) continue;
                String json = new String(zip.getInputStream(about).readAllBytes(), StandardCharsets.UTF_8);
                Matcher id = Pattern.compile("\\"id\\"\\\\s*:\\\\s*\\"([^\\"]+)\\"").matcher(json);
                if (!id.find()) continue;
                urls.add(jar.toURI().toURL());
                Matcher main = Pattern.compile("\\"main\\"\\\\s*:\\\\s*\\\\[\\\\s*\\"([^\\"]+)\\"").matcher(json);
                if (main.find()) mains.add(new String[] { id.group(1), main.group(1) });
                Matcher list = Pattern.compile("\\"fabric-gametest\\"\\\\s*:\\\\s*\\\\[([^\\\\]]*)\\\\]").matcher(json);
                if (list.find()) {
                    Matcher name = Pattern.compile("\\"([^\\"]+)\\"").matcher(list.group(1));
                    while (name.find()) tests.add(new String[] { id.group(1), name.group(1) });
                }
            }
        }
        URLClassLoader loader = new URLClassLoader(urls.toArray(new URL[0]), Main.class.getClassLoader());
        for (String[] mod : mains) {
            try {
                ((net.fabricmc.api.ModInitializer) loader.loadClass(mod[1]).getDeclaredConstructor().newInstance()).onInitialize();
            } catch (Throwable error) {
                say("ERROR", "Could not execute entrypoint stage 'main' due to errors, provided by '" + mod[0] + "' at '" + mod[1] + "'!");
                say("ERROR", String.valueOf(error.getCause() == null ? error : error.getCause()));
                System.exit(1);
            }
        }
        StringBuilder xml = new StringBuilder("<?xml version=\\"1.0\\" encoding=\\"UTF-8\\"?><testsuite name=\\"Game Tests\\">");
        int failed = 0;
        for (String[] test : tests) {
            Class<?> type = loader.loadClass(test[1]);
            Object suite = type.getDeclaredConstructor().newInstance();
            for (Method method : type.getDeclaredMethods()) {
                GameTest marked = method.getAnnotation(GameTest.class);
                if (marked == null) continue;
                String name = (test[0] + ":" + type.getSimpleName() + "_" + method.getName()).toLowerCase();
                GameTestHelper helper = new GameTestHelper();
                String wrong = null;
                try {
                    method.invoke(suite, helper);
                    if (!helper.succeeded) wrong = "Didn't succeed within " + marked.maxTicks() + " ticks";
                } catch (Throwable error) {
                    wrong = String.valueOf(error.getCause() == null ? error.getMessage() : error.getCause().getMessage());
                }
                xml.append("<testcase name=\\"").append(name).append("\\" classname=\\"").append(name).append("\\" time=\\"0.05\\"");
                if (wrong == null) xml.append("/>");
                else {
                    String told = wrong.replace("&", "&amp;").replace("<", "&lt;").replace("\\"", "&quot;");
                    xml.append("><").append(marked.required() ? "failure" : "skipped").append(" message=\\"").append(told).append("\\"/></testcase>");
                    if (marked.required()) failed++;
                    say("ERROR", name + " failed! " + wrong);
                }
            }
        }
        xml.append("</testsuite>");
        String report = System.getProperty("fabric-api.gametest.report-file");
        if (report != null) Files.writeString(Path.of(report), xml.toString());
        say("INFO", "========= " + failed + " required tests failed =========");
        System.exit(failed);
    }
}
`,
};

/**
 * A game that does what matters here and nothing else: it looks through its mods folder, lists the
 * mods as the loader does, runs each one's entry point, and then says what the real game says at
 * its title screen. It writes its log the way the game does and stays open until it is closed.
 */
const GAME = {
  'game/Main.java': `package game;

import java.io.File;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

public class Main {
    static void say(String level, String text) {
        System.out.println("[12:00:00] [main/" + level + "]: " + text);
    }

    public static void main(String[] args) throws Exception {
        File[] jars = new File("mods").listFiles((dir, name) -> name.endsWith(".jar"));
        List<String[]> mods = new ArrayList<>();
        List<URL> urls = new ArrayList<>();
        for (File jar : jars == null ? new File[0] : jars) {
            try (ZipFile zip = new ZipFile(jar)) {
                ZipEntry about = zip.getEntry("fabric.mod.json");
                if (about == null) continue;
                String json = new String(zip.getInputStream(about).readAllBytes(), StandardCharsets.UTF_8);
                Matcher id = Pattern.compile("\\"id\\"\\\\s*:\\\\s*\\"([^\\"]+)\\"").matcher(json);
                Matcher main = Pattern.compile("\\"main\\"\\\\s*:\\\\s*\\\\[\\\\s*\\"([^\\"]+)\\"").matcher(json);
                if (!id.find()) continue;
                mods.add(new String[] { id.group(1), main.find() ? main.group(1) : null });
                urls.add(jar.toURI().toURL());
            }
        }
        StringBuilder list = new StringBuilder("Loading " + (mods.size() + 1) + " mods:");
        list.append("\\n\\t- minecraft 26.1");
        for (String[] mod : mods) list.append("\\n\\t- ").append(mod[0]).append(" 0.1.0");
        say("INFO", list.toString());
        URLClassLoader loader = new URLClassLoader(urls.toArray(new URL[0]), Main.class.getClassLoader());
        for (String[] mod : mods) {
            if (mod[1] == null) continue;
            try {
                Object entry = loader.loadClass(mod[1]).getDeclaredConstructor().newInstance();
                ((net.fabricmc.api.ModInitializer) entry).onInitialize();
            } catch (Throwable error) {
                say("ERROR", "Could not execute entrypoint stage 'main' due to errors, provided by '" + mod[0] + "' at '" + mod[1] + "'!");
                say("ERROR", String.valueOf(error.getCause() == null ? error : error.getCause()));
                System.exit(1);
            }
        }
        say("WARN", "Unable to play empty soundEvent: minecraft:entity.generic.nothing");
        say("INFO", "Sound engine started");
        say("INFO", "Created: 1024x512x4 minecraft:textures/atlas/blocks.png-atlas");
        Thread.sleep(600_000);
    }
}
`,
};
