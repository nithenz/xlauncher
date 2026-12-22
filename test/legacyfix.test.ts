import { expect, it } from 'vitest';
import { buildArguments, type LaunchInput } from '../src/main/core/launch';
import { legacyFix, swapsColors } from '../src/main/core/legacyfix';
import type { VersionJson } from '../src/main/core/meta';

const old: VersionJson = {
  id: '1.2.5', mainClass: 'net.minecraft.launchwrapper.Launch', libraries: [], minecraftArguments: '${auth_player_name} ${auth_session}',
};
const later: VersionJson = { ...old, id: '1.6.4', mainClass: 'net.minecraft.client.main.Main' };
const mac = { os: 'osx', arch: 'arm64' } as const;

it('finds the versions and computers that mix up red and blue', () => {
  expect(swapsColors(old, mac)).toBe(true);
  expect(swapsColors(later, mac)).toBe(false);
  expect(swapsColors(old, { os: 'osx', arch: 'x64' })).toBe(false);
  expect(swapsColors(old, { os: 'windows', arch: 'arm64' })).toBe(false);
});

it('adds LegacyFix to the game only where it is needed', () => {
  const start = (colorFix?: string, jvmArgs = '') => {
    const args = buildArguments({
      prepared: {
        version: old, target: { os: 'osx', arch: 'x64', version: '25' }, java: 'java', javaMajor: 8,
        classpath: ['/one.jar'], nativesDir: '/natives', assetsDir: '/assets', colorFix,
      },
      player: { name: 'mossbyte', uuid: 'id', token: 'secret', xuid: '', clientId: '', demo: false },
      gameDir: '/game', ram: 2, jvmArgs, gameArgs: '', window: 'default', quickPlay: {}, launcherVersion: '1',
    } satisfies LaunchInput);
    return args.slice(0, args.indexOf(old.mainClass));
  };
  expect(start().join(' ')).not.toContain('lf.');
  const fixed = start('/libraries/legacyfix.jar');
  expect(fixed).toContain('-javaagent:/libraries/legacyfix.jar');
  // It would empty the folder that the launcher puts the sounds in.
  expect(fixed).toContain('-Dlf.keep-resources');
  // Someone's own agent doesn't take its place.
  expect(start('/libraries/legacyfix.jar', '-javaagent:/mine.jar')).toEqual(expect.arrayContaining(['-javaagent:/mine.jar', '-javaagent:/libraries/legacyfix.jar']));
});

it('downloads exactly the build it was tested with', () => {
  const { urls, path, sha1, size } = legacyFix();
  expect(urls[0]!.endsWith(path.split(/[\\/]/).at(-1)!)).toBe(true);
  expect(sha1).toMatch(/^[0-9a-f]{40}$/);
  expect(size).toBeGreaterThan(0);
});
