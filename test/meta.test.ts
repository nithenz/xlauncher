import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { mavenPath, mergeVersions, planLibraries, runsOnArm, type VersionJson } from '../src/main/core/meta';
import { paths, setRoot } from '../src/main/core/paths';
import type { Target } from '../src/main/core/platform';

const mac: Target = { os: 'osx', arch: 'arm64', version: '25.0.0' };
const lib = (name: string, extra = {}) => ({
  name, downloads: { artifact: { path: mavenPath(name), url: `https://libraries.minecraft.net/${mavenPath(name)}`, sha1: 'a', size: 1 } }, ...extra,
});
const version = (extra: Partial<VersionJson>): VersionJson => ({ id: '1', mainClass: 'Main', libraries: [], ...extra });

beforeAll(async () => setRoot(await mkdtemp(join(tmpdir(), 'xl-'))));

it('turns Maven names into paths', () => {
  expect(mavenPath('org.lwjgl:lwjgl:3.3.1')).toBe('org/lwjgl/lwjgl/3.3.1/lwjgl-3.3.1.jar');
  expect(mavenPath('a.b:c:1:natives-macos')).toBe('a/b/c/1/c-1-natives-macos.jar');
  expect(mavenPath('de.oceanlabs.mcp:mcp_config:1.20.1@zip')).toBe('de/oceanlabs/mcp/mcp_config/1.20.1/mcp_config-1.20.1.zip');
});

describe('loader versions', () => {
  it('replaces a library with the loader\'s own version of it and keeps the rest', () => {
    const merged = mergeVersions(
      version({ id: 'fabric', mainClass: 'Knot', libraries: [lib('org.ow2.asm:asm:9.9')], arguments: { jvm: ['-Dfabric'] } }),
      version({ id: '1.21', libraries: [lib('org.ow2.asm:asm:9.6'), lib('org.lwjgl:lwjgl:3'), lib('org.lwjgl:lwjgl:3:natives-macos')], arguments: { jvm: ['-cp'], game: ['--x'] } }),
    );
    expect(merged.id).toBe('fabric');
    expect(merged.mainClass).toBe('Knot');
    expect(merged.libraries.map((l) => l.name)).toEqual(['org.ow2.asm:asm:9.9', 'org.lwjgl:lwjgl:3', 'org.lwjgl:lwjgl:3:natives-macos']);
    expect(merged.arguments).toMatchObject({ jvm: ['-cp', '-Dfabric'], game: ['--x'] });
  });
});

describe('libraries', () => {
  it('skips other systems and unpacks old natives instead of putting them on the classpath', () => {
    const plan = planLibraries(version({
      libraries: [
        lib('win:only:1', { rules: [{ action: 'allow', os: { name: 'windows' } }] }),
        lib('shared:one:1'),
        { name: 'org.lwjgl.lwjgl:lwjgl-platform:2.9.2', natives: { osx: 'natives-osx' }, extract: { exclude: ['META-INF/'] },
          downloads: { classifiers: { 'natives-osx': { path: 'n/osx.jar', url: 'https://x/n/osx.jar' } } } },
      ],
    }), mac);
    expect(plan.classpath).toEqual([join(paths.libraries, 'shared/one/1/one-1.jar')]);
    expect(plan.natives).toEqual([{ jar: join(paths.libraries, 'n/osx.jar'), exclude: ['META-INF/'] }]);
    expect(plan.files).toHaveLength(2);
  });
  it('does not download files Forge makes itself, and upgrades old addresses to https', () => {
    const plan = planLibraries(version({
      libraries: [
        { name: 'net.minecraftforge:forge:1:client', downloads: { artifact: { path: 'f.jar', url: '' } } },
        { name: 'org.scala-lang:scala-library:2.11.1', url: 'http://files.minecraftforge.net/maven/' },
        { name: 'server:only:1', clientreq: false },
      ],
    }), mac);
    expect(plan.classpath).toHaveLength(2);
    expect(plan.files).toHaveLength(1);
    expect(plan.files[0]!.urls.every((u) => u.startsWith('https://'))).toBe(true);
  });
});

it('knows which versions need Intel Java on Apple silicon', () => {
  expect(runsOnArm(version({ libraries: [lib('org.lwjgl:lwjgl:3.2.1:natives-macos')] }), 'osx')).toBe(false);
  expect(runsOnArm(version({ libraries: [lib('org.lwjgl:lwjgl:3.3.1:natives-macos'), lib('org.lwjgl:lwjgl:3.3.1:natives-macos-arm64')] }), 'osx')).toBe(true);
  expect(runsOnArm(version({ libraries: [{ name: 'l:p:2', natives: { osx: 'natives-osx' } }] }), 'osx')).toBe(false);
});
