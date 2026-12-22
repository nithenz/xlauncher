import { describe, expect, it } from 'vitest';
import { buildArguments, canQuickPlay, splitArguments, type LaunchInput } from '../src/main/core/launch';
import type { VersionJson } from '../src/main/core/meta';

const modern: VersionJson = {
  id: '26.4.1', mainClass: 'Main', libraries: [],
  arguments: {
    'default-user-jvm': [{ rules: [{ action: 'allow', os: { name: 'osx' } }], value: ['-XX:+UseZGC'] }],
    jvm: [{ rules: [{ action: 'allow', os: { name: 'osx' } }], value: ['-XstartOnFirstThread'] }, '-Djava.library.path=${natives_directory}/java', '-cp', '${classpath}'],
    game: [
      '--username', '${auth_player_name}', '--accessToken', '${auth_access_token}',
      { rules: [{ action: 'allow', features: { is_demo_user: true } }], value: '--demo' },
      { rules: [{ action: 'allow', features: { has_custom_resolution: true } }], value: ['--width', '${resolution_width}', '--height', '${resolution_height}'] },
      { rules: [{ action: 'allow', features: { is_quick_play_singleplayer: true } }], value: ['--quickPlaySingleplayer', '${quickPlaySingleplayer}'] },
      { rules: [{ action: 'allow', features: { is_quick_play_multiplayer: true } }], value: ['--quickPlayMultiplayer', '${quickPlayMultiplayer}'] },
    ],
  },
};
const legacy: VersionJson = {
  id: '1.7.10', mainClass: 'Main', libraries: [], minecraftArguments: '--username ${auth_player_name} --gameDir ${game_directory} --userProperties ${user_properties}',
};
const input = (version: VersionJson, extra: Partial<LaunchInput> = {}): LaunchInput => ({
  prepared: {
    version, target: { os: 'osx', arch: 'arm64', version: '25' }, java: 'java', javaMajor: 25,
    classpath: ['/a b/one.jar', '/two.jar'], nativesDir: '/natives', assetsDir: '/assets',
  },
  player: { name: 'mossbyte', uuid: 'id', token: 'secret', xuid: '', clientId: '', demo: false },
  gameDir: '/games/my world', ram: 6, jvmArgs: '', window: 'default', quickPlay: {}, launcherVersion: '1', ...extra,
});

describe('launch command', () => {
  it('fills in modern versions for macOS', () => {
    const args = buildArguments(input(modern));
    expect(args).toContain('-Xmx6G');
    expect(args).toContain('-XX:+UseZGC');
    expect(args).toContain('-XstartOnFirstThread');
    expect(args[args.indexOf('-cp') + 1]).toBe('/a b/one.jar:/two.jar');
    expect(args.slice(args.indexOf('Main'))).toEqual(['Main', '--username', 'mossbyte', '--accessToken', 'secret']);
    expect(args.join(' ')).not.toContain('${');
  });
  it('uses the person\'s own JVM settings instead of the suggested ones', () => {
    const args = buildArguments(input(modern, { jvmArgs: '-XX:+UseG1GC' }));
    expect(args).toContain('-XX:+UseG1GC');
    expect(args).not.toContain('-XX:+UseZGC');
  });
  it('opens worlds and servers directly, and sets the window size', () => {
    expect(buildArguments(input(modern, { quickPlay: { world: 'Ice road' } })).slice(-2)).toEqual(['--quickPlaySingleplayer', 'Ice road']);
    expect(buildArguments(input(modern, { quickPlay: { server: 'a.b:1' } })).slice(-2)).toEqual(['--quickPlayMultiplayer', 'a.b:1']);
    expect(buildArguments(input(modern, { window: '1280x720' })).slice(-4)).toEqual(['--width', '1280', '--height', '720']);
    expect(buildArguments(input(modern, { window: 'fullscreen' })).at(-1)).toBe('--fullscreen');
  });
  it('handles old versions, which only know one line of arguments', () => {
    const demo = { name: 'Player', uuid: '0', token: '0', xuid: '', clientId: '', demo: true };
    const args = buildArguments(input(legacy, { player: demo, window: '1280x720', quickPlay: { server: 'play.example.net' } }));
    expect(args).toContain('-Djava.library.path=/natives');
    expect(args.slice(args.indexOf('Main'))).toEqual([
      'Main', '--username', 'Player', '--gameDir', '/games/my world', '--userProperties', '{}', '--demo',
      '--width', '1280', '--height', '720', '--server', 'play.example.net', '--port', '25565',
    ]);
  });
});

it('knows from the version alone whether worlds can be opened directly', async () => {
  const known = await Promise.all(['26.4.1', '1.20', '23w14a', '26w51a', '1.19.4', '1.7.10', '22w45a', 'b1.7.3'].map(canQuickPlay));
  expect(known).toEqual([true, true, true, true, false, false, false, false]);
});

it('splits arguments like a shell', () => {
  expect(splitArguments(`-Da=1  -Dpath="C:\\My Games" '-Dq=a b'`)).toEqual(['-Da=1', '-Dpath=C:\\My Games', '-Dq=a b']);
  expect(splitArguments('   ')).toEqual([]);
});
