import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { writeJson } from '../src/main/core/files';
import { createInstance } from '../src/main/core/instances';
import { instanceLibraries } from '../src/main/core/libraries';
import { mavenPath, saveVersionJson } from '../src/main/core/meta';
import { paths, setRoot } from '../src/main/core/paths';
import { host } from '../src/main/core/platform';

const input = { name: 'Moss', scene: 'meadow', mc: '1.21.1', ram: 4 } as const;
const lib = (name: string, size = 10) => ({ name, downloads: { artifact: { path: mavenPath(name), url: `https://libraries.minecraft.net/${mavenPath(name)}`, size } } });

beforeEach(async () => {
  await setRoot(await mkdtemp(join(tmpdir(), 'xl-')));
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
  await writeJson(join(paths.cache, 'version_manifest_v2.json'), { latest: {}, versions: [] });
  await saveVersionJson({
    id: '1.21.1', mainClass: 'Main',
    libraries: [
      lib('org.ow2.asm:asm:9.6'), lib('org.lwjgl:lwjgl:3.3.3'), lib('org.lwjgl:lwjgl:3.3.3'), lib('com.mojang:brigadier:1.3.10'),
      { ...lib('other:system:1'), rules: [{ action: 'disallow' }] },
      { name: 'org.lwjgl:platform:2', natives: { [host.os]: 'natives-here' }, downloads: { classifiers: { 'natives-here': { path: 'n/here.jar', url: 'https://x/n/here.jar' } } } },
    ],
  });
});

it('lists what this computer needs once, by name, and tells what is there', async () => {
  const jar = join(paths.libraries, mavenPath('com.mojang:brigadier:1.3.10'));
  await mkdir(dirname(jar), { recursive: true });
  await writeFile(jar, 'jar');
  const { libraries, complete } = await instanceLibraries(await createInstance({ ...input, loader: 'vanilla' }));
  expect(complete).toBe(true);
  expect(libraries.map((l) => l.name)).toEqual(['asm', 'brigadier', 'lwjgl', 'platform']);
  expect(libraries[0]).toMatchObject({ group: 'org.ow2.asm', version: '9.6', from: 'Minecraft', size: 10, exists: false });
  expect(libraries[1]).toMatchObject({ path: jar, size: 3, exists: true });
  expect(libraries[3]).toMatchObject({ id: 'org.lwjgl:platform:2:natives-here', classifier: 'natives-here', path: join(paths.libraries, 'n/here.jar') });
});

it('tells the libraries of the loader apart once it is installed', async () => {
  const instance = await createInstance({ ...input, loader: 'fabric', loaderVersion: '0.16.9' });
  const before = await instanceLibraries(instance);
  expect(before.complete).toBe(false);
  expect(before.libraries.every((l) => l.from === 'Minecraft')).toBe(true);

  await saveVersionJson({
    id: 'fabric-loader-0.16.9-1.21.1', inheritsFrom: '1.21.1', mainClass: 'Knot',
    libraries: [{ name: 'net.fabricmc:fabric-loader:0.16.9', url: 'https://maven.fabricmc.net/' }, { name: 'org.ow2.asm:asm:9.7.1', url: 'https://maven.fabricmc.net/' }],
  });
  const { libraries, complete } = await instanceLibraries(instance);
  expect(complete).toBe(true);
  expect(libraries.filter((l) => l.from === 'Fabric').map((l) => l.id)).toEqual(['org.ow2.asm:asm:9.7.1', 'net.fabricmc:fabric-loader:0.16.9']);
  // The loader's version of a library takes the place of Minecraft's.
  expect(libraries.filter((l) => l.name === 'asm')).toHaveLength(1);
});
