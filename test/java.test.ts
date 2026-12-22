import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JAVA_RECHECK, type Instance } from '@shared/types';
import { addCustomRuntime, findRuntimes, javaEnv, listRuntimes, lookAt, meddlers, planRuntime, removeRuntime } from '../src/main/core/java';
import { homesInRegistry, javaPlaces, programsAt, programsOnPath } from '../src/main/core/java-places';
import { prepare } from '../src/main/core/launch';
import type { VersionJson } from '../src/main/core/meta';
import { paths, setRoot } from '../src/main/core/paths';
import { host } from '../src/main/core/platform';

let dir = '';
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'xl-')));
  await setRoot(join(dir, 'game'));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const has = (places: string[][], ...place: string[]) => expect(places).toContainEqual(place);
const nobody = { env: {} };

describe('places to look for Java', () => {
  it('knows the usual ones on every system', () => {
    const mac = javaPlaces({ os: 'osx', home: '/Users/a', ...nobody });
    has(mac, '/Library/Java/JavaVirtualMachines', '*');
    has(mac, '/Users/a/Library/Java/JavaVirtualMachines', '*');
    has(mac, '/opt/homebrew/opt', 'openjdk*');
    has(mac, '/Users/a/Library/Application Support/minecraft/runtime', '*', '*', '*');
    const linux = javaPlaces({ os: 'linux', home: '/home/a', ...nobody });
    has(linux, '/usr/lib/jvm', '*');
    has(linux, '/home/a/.sdkman/candidates/java', '*');
    has(linux, '/home/a/.local/share/mise/installs/java', '*');
    const windows = javaPlaces({ os: 'windows', home: 'C:\\Users\\a', env: { ProgramFiles: 'D:\\Programs' } });
    has(windows, 'D:\\Programs\\Eclipse Adoptium', '*');
    has(windows, 'D:\\Programs\\Microsoft', 'jdk*');
    has(windows, 'C:\\Users\\a\\AppData\\Local\\Programs\\Eclipse Adoptium', '*');
  });
  it('follows variables, unless they hold something else than a full path', () => {
    const places = javaPlaces({ os: 'linux', home: '/home/a', env: { JAVA_HOME: '/srv/jdk', JDK_HOME: 'jdk', SDKMAN_DIR: '/srv/sdkman' } });
    has(places, '/srv/jdk');
    has(places, '/srv/sdkman/candidates/java', '*');
    expect(places.flat()).not.toContain('jdk');
  });
  it('reads what installers wrote to the Windows registry', () => {
    const output = [
      '', 'HKEY_LOCAL_MACHINE\\SOFTWARE\\JavaSoft\\JDK', '    CurrentVersion    REG_SZ    21', '',
      'HKEY_LOCAL_MACHINE\\SOFTWARE\\JavaSoft\\JDK\\21', '    JavaHome    REG_SZ    C:\\Program Files\\Java\\jdk-21', '',
      'HKEY_LOCAL_MACHINE\\SOFTWARE\\Eclipse Adoptium\\JDK\\17\\hotspot\\MSI', '    Path    REG_SZ    E:\\My Java\\jdk-17\\', '    Main    REG_DWORD    0x1', '',
      'HKEY_LOCAL_MACHINE\\SOFTWARE\\Azul Systems\\Zulu\\zulu-8', '    InstallationPath    REG_SZ    C:\\Program Files\\Zulu\\zulu-8\\', '',
    ].join('\r\n');
    expect(homesInRegistry(output)).toEqual(['C:\\Program Files\\Java\\jdk-21', 'E:\\My Java\\jdk-17\\', 'C:\\Program Files\\Zulu\\zulu-8\\']);
  });
});

// The programs below are shell scripts that answer like Java does.
describe.skipIf(process.platform === 'win32')('Java on this computer', () => {
  const arch = { arm64: 'aarch64', x64: 'amd64', x86: 'i386' }[host.arch];
  const at = (...names: string[]) => join(dir, ...names);
  const runs = async () => (await readFile(at('runs'), 'utf8').catch(() => '')).split('\n').filter(Boolean).length;

  async function script(path: string, text: string) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `#!/bin/sh\n${text}\n`);
    await chmod(path, 0o755);
    return path;
  }
  const java = (home: string, build: string, { os = arch, reports = home } = {}) => script(join(home, 'bin/java'), [
    `echo run >> '${at('runs')}'`,
    `[ -z "$_JAVA_OPTIONS" ] || exit 1`,
    `printf '    java.home = ${reports}\\n    java.version = ${build}\\n    os.arch = ${os}\\n' >&2`,
  ].join('\n'));
  const link = async (target: string, path: string) => {
    await mkdir(dirname(path), { recursive: true });
    await symlink(target, path);
  };
  const found = async () => (await listRuntimes()).map((r) => [r.major, r.path]);

  it('finds the program in every kind of folder', async () => {
    const plain = await java(at('jvms/jdk-21'), '21.0.5');
    const mac = await java(at('jvms/temurin-17.jdk/Contents/Home'), '17.0.9');
    const brew = await java(at('opt/openjdk@25/libexec/openjdk.jdk/Contents/Home'), '25');
    await java(at('opt/other'), '11');
    const deep = await java(at('gradle/one/jdk-8'), '1.8.0_402');
    await mkdir(at('jvms/empty'));
    const programs = await programsAt([[at('jvms'), '*'], [at('opt'), 'openjdk*'], [at('gradle'), '*', '*'], [at('missing'), '*'], [at('jvms/jdk-21')]], 'linux');
    expect(programs.sort()).toEqual([plain, mac, brew, deep].sort());
  });

  it('follows links on the PATH and skips folders that depend on where it runs', async () => {
    const real = await java(at('jdk-21'), '21.0.5');
    await link(real, at('bin/java'));
    expect(await programsOnPath({ os: host.os, home: dir, env: { PATH: ['', '.', at('nothing'), at('bin')].join(delimiter) } })).toEqual([real]);
  });

  it('lists each Java once, under the name that survives an update', async () => {
    const real = await java(at('Cellar/openjdk@21/21.0.5'), '21.0.5');
    await link(at('Cellar/openjdk@21/21.0.5'), at('opt/openjdk@21'));
    await link(at('Cellar/openjdk@21/21.0.5'), at('opt/jdk'));
    await lookAt([real, at('opt/jdk/bin/java'), at('opt/openjdk@21/bin/java')]);
    expect(await listRuntimes()).toEqual([
      { id: expect.stringMatching(/^found-[0-9a-f]{10}$/), major: 21, build: '21.0.5', arch: host.arch, managed: false, found: true, path: at('opt/openjdk@21/bin/java') },
    ]);
  });

  it('takes the two programs of a Java 8 as one', async () => {
    const home = at('jdk1.8.0_402');
    const outer = await java(home, '1.8.0_402', { reports: join(home, 'jre') });
    const inner = await java(join(home, 'jre'), '1.8.0_402');
    await lookAt([inner, outer]);
    expect(await found()).toEqual([[8, outer]]);
  });

  it('points to the Java behind a version manager, not to its script', async () => {
    const real = await java(at('installs/java/21'), '21.0.5');
    await lookAt([await script(at('shims/java'), `exec '${real}' "$@"`)]);
    expect(await found()).toEqual([[21, real]]);
  });

  it('asks again only when a Java has changed, and forgets one that is gone', async () => {
    const path = await java(at('jdk'), '21.0.5');
    const other = await java(at('jdk-17'), '17.0.9');
    const broken = await script(at('broken/bin/java'), 'exit 1');
    await lookAt([path, other, broken]);
    await lookAt([path, other, broken]);
    expect(await runs()).toBe(2);
    await java(at('jdk'), '25.0.1-changed');
    await lookAt([path, other]);
    expect(await runs()).toBe(3);
    expect(await found()).toEqual([[25, path], [17, other]]);
    await rm(at('jdk-17'), { recursive: true });
    expect(await found()).toEqual([[25, path]]);
  });

  it('looks through the computer again only after a while or when told to', async () => {
    vi.stubEnv('HOME', dir);
    const known = async (force?: boolean) => (await findRuntimes(force)).filter((r) => r.path.startsWith(dir)).map((r) => r.major);
    await java(at('.jdks/one'), '97.0.1');
    expect(await known()).toEqual([97]);
    await java(at('.jdks/two'), '98.0.1');
    expect(await known()).toEqual([97]);
    expect(await known(true)).toEqual([98, 97]);
    await java(at('.jdks/three'), '99.0.1');
    const file = join(paths.cache, 'java-found.json');
    const ago = (ms: number) => utimes(file, new Date(), new Date(Date.now() - ms));
    await ago(JAVA_RECHECK - 5000);
    expect(await known()).toEqual([98, 97]);
    await ago(JAVA_RECHECK);
    expect(await known()).toEqual([99, 98, 97]);
  });

  it('keeps a found Java the same runtime when someone adds and removes it', async () => {
    const path = await java(at('jdk-21'), '21.0.5');
    await link(at('jdk-21'), at('mine'));
    await lookAt([path]);
    const [before] = await listRuntimes();
    expect(await addCustomRuntime(at('mine'))).toEqual({ ...before, found: undefined });
    expect(await listRuntimes()).toHaveLength(1);
    expect((await listRuntimes())[0]!.found).toBeUndefined();
    await removeRuntime(before!.id);
    expect(await listRuntimes()).toEqual([before]);
  });

  it('leaves out variables that change how Java runs', async () => {
    expect(javaEnv({ PATH: '/bin', _JAVA_OPTIONS: '-Xmx1g', JDK_JAVA_OPTIONS: '-x', JAVA_HOME: '/jdk' })).toEqual({ PATH: '/bin', JAVA_HOME: '/jdk' });
    expect(meddlers({ java_tool_options: '-x', PATH: '' })).toEqual(['java_tool_options']);
    vi.stubEnv('_JAVA_OPTIONS', '-Xmx64m');
    await lookAt([await java(at('jdk-21'), '21.0.5')]);
    expect(await listRuntimes()).toHaveLength(1);
  });

  describe('when Mojang cannot be reached', () => {
    // No real Java has this version, so what is installed here makes no difference.
    const version = { javaVersion: { component: 'java-runtime-test', majorVersion: 99 } } as VersionJson;
    const other = host.arch === 'x64' ? 'aarch64' : 'amd64';
    const plan = () => planRuntime(version, host, 'auto');

    beforeEach(async () => {
      // Unlike a missing connection, this answer isn't worth asking for again, so the tests don't wait.
      vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
      vi.stubEnv('HOME', dir);
      const entry = { 'java-runtime-test': [{ manifest: { url: 'https://example.invalid/manifest.json', sha1: '' }, version: { name: '99.0.1' } }] };
      const systems = ['mac-os', 'mac-os-arm64', 'linux', 'linux-arm64', 'linux-i386', 'windows-x64'];
      await mkdir(paths.cache, { recursive: true });
      await writeFile(join(paths.cache, 'java-runtimes.json'), JSON.stringify(Object.fromEntries(systems.map((s) => [s, entry]))));
    });

    it('uses the newest Java here with the same version and architecture', async () => {
      await java(at('.jdks/old'), '99.0.2');
      const best = await java(at('.jdks/new'), '99.0.10');
      await java(at('.jdks/foreign'), '99.0.11', { os: other });
      await java(at('.jdks/later'), '100.0.1');
      const { major, files, standIn, finish } = await plan();
      expect({ major, files, standIn, path: await finish() }).toEqual({ major: 99, files: [], standIn: true, path: best });
    });
    it('puts a Java that someone added first, if it is still there', async () => {
      const best = await java(at('.jdks/new'), '99.0.10');
      const added = await java(at('added'), '99.0.1');
      await addCustomRuntime(at('added'));
      expect(await (await plan()).finish()).toBe(added);
      await rm(at('added'), { recursive: true });
      expect(await (await plan()).finish()).toBe(best);
      // One that is gone stays out, also when it was the newest.
      await java(at('added'), '99.0.20');
      await addCustomRuntime(at('added'));
      await rm(at('added'), { recursive: true });
      expect(await (await plan()).finish()).toBe(best);
    });
    it('says what to do when nothing fits', async () => {
      await java(at('.jdks/foreign'), '99.0.11', { os: other });
      await expect(plan()).rejects.toThrow("Couldn't get Java 99 for this computer");
    });
    it('looks for a chosen Java again before giving up on it', async () => {
      await java(at('.jdks/jdk-99'), '99.0.10');
      await plan();
      const { id, path } = (await listRuntimes()).find((r) => r.major === 99)!;
      await rm(join(paths.cache, 'java-found.json'));
      const chosen = await planRuntime(version, host, id);
      expect([await chosen.finish(), chosen.standIn]).toEqual([path, undefined]);
      await expect(planRuntime(version, host, 'found-0000000000')).rejects.toThrow('is gone');
    });
    it('starts the game with a Java from here when only the files of the runtime are missing', async () => {
      const site: Record<string, unknown> = {
        'version_manifest_v2.json': { latest: {}, versions: [{ id: 'test', type: 'release', url: 'https://example.invalid/test.json' }] },
        'test.json': {
          ...version, id: 'test', mainClass: 'Main', libraries: [], assets: 'test',
          assetIndex: { id: 'test', url: 'https://example.invalid/assets.json' }, downloads: { client: { url: 'https://example.invalid/client.jar' } },
        },
        'assets.json': { objects: {} },
        'client.jar': 'jar',
        'manifest.json': { files: { 'bin/java': { type: 'file', executable: true, downloads: { raw: { url: 'https://example.invalid/java', sha1: 'x', size: 1 } } } } },
      };
      vi.stubGlobal('fetch', async (url: string) => {
        const page = site[url.split('/').at(-1)!];
        return page ? Response.json(page) : new Response('', { status: 404 });
      });
      const start = () => prepare({ mc: 'test', loader: 'vanilla', java: 'auto' } as Instance, at('instance'), { signal: new AbortController().signal, verify: true, onProgress: () => {} });
      await expect(start()).rejects.toThrow('answered with 404');
      const here = await java(at('.jdks/jdk-99'), '99.0.10');
      expect(await start()).toMatchObject({ java: here, javaMajor: 99, javaStandIn: true });
    });
  });
});
