import { chmod, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { createInstance, folder, gameDir } from '../src/main/core/instances';
import { listRuntimes, runtimeDetails } from '../src/main/core/java';
import { instancePaths } from '../src/main/core/locations';
import { paths, setRoot } from '../src/main/core/paths';

beforeEach(async () => setRoot(await mkdtemp(join(tmpdir(), 'xl-'))));
const input = { name: 'Moss', scene: 'meadow', mc: '1.21.1', ram: 4 } as const;

describe('instance paths', () => {
  it('lists the folders of a modded instance and tells which exist', async () => {
    const instance = await createInstance({ ...input, loader: 'fabric', loaderVersion: '0.16.9' });
    await mkdir(join(gameDir(instance.id), 'mods'));
    const list = await instancePaths(instance);
    const at = (id: string) => list.find((p) => p.id === id);
    expect(list.slice(0, 2).map((p) => p.path)).toEqual([folder(instance.id), gameDir(instance.id)]);
    expect(at('mods')).toMatchObject({ path: join(gameDir(instance.id), 'mods'), exists: true, shared: false });
    expect(at('saves')).toMatchObject({ exists: false });
    expect(at('details')).toMatchObject({ kind: 'file', exists: true });
    expect(at('loader')).toMatchObject({ path: join(paths.versions, 'fabric-loader-0.16.9-1.21.1'), shared: true });
    expect(new Set(list.map((p) => p.id)).size).toBe(list.length);
  });

  it('leaves out what an instance has no use for', async () => {
    const vanilla = (await instancePaths(await createInstance({ ...input, loader: 'vanilla' }))).map((p) => p.id);
    for (const id of ['mods', 'config', 'loader']) expect(vanilla).not.toContain(id);
    // The loader's build is only known after the first launch.
    const fresh = (await instancePaths(await createInstance({ ...input, loader: 'forge' }))).map((p) => p.id);
    expect(fresh).toContain('mods');
    expect(fresh).not.toContain('loader');
  });
});

describe.skipIf(process.platform === 'win32')('runtime details', () => {
  const install = async (script: string) => {
    const home = join(paths.runtimes, 'java-runtime-delta-test');
    await mkdir(join(home, 'bin'), { recursive: true });
    await writeFile(join(home, 'bin/java'), script);
    await chmod(join(home, 'bin/java'), 0o755);
    await writeFile(join(home, '.xlauncher.json'), JSON.stringify({ component: 'java-runtime-delta', major: 21, build: '21.0.7', arch: 'arm64', java: 'bin/java' }));
    return { home, id: (await listRuntimes())[0]!.id };
  };

  it('asks Java about itself', async () => {
    const { id } = await install(`#!/bin/sh
cat >&2 <<END
Property settings:
    java.home = /opt/java
    java.runtime.version = 21.0.7+6-LTS
    java.vendor = Microsoft
    java.version = 21.0.7
    java.vm.name = OpenJDK 64-Bit Server VM
    os.arch = aarch64
END
`);
    expect(await runtimeDetails(id)).toMatchObject({
      runs: true, home: '/opt/java', fullVersion: '21.0.7+6-LTS', vendor: 'Microsoft', vm: 'OpenJDK 64-Bit Server VM', component: 'java-runtime-delta',
    });
  });

  it('still knows the basics when Java does not start', async () => {
    const { home, id } = await install('#!/bin/sh\nexit 1\n');
    const details = await runtimeDetails(id);
    expect(details).toMatchObject({ runs: false, home, component: 'java-runtime-delta' });
    expect(details.size).toBeGreaterThan(0);
  });
});
