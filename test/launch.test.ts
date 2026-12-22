import { describe, expect, it } from 'vitest';
import { buildArguments, canQuickPlay, commandLines, nameParts, optionValue, splitArguments, TOKEN, type LaunchInput } from '../src/main/core/launch';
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
  gameDir: '/games/my world', ram: 6, jvmArgs: '', gameArgs: '', window: 'default', quickPlay: {}, launcherVersion: '1', ...extra,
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
  it('replaces its own Java options with the ones the person typed', () => {
    const java = (jvmArgs: string, version = modern) => {
      const args = buildArguments(input(version, { jvmArgs }));
      return args.slice(0, args.indexOf('Main'));
    };
    const rest = ['-XstartOnFirstThread', '-Djava.library.path=/natives/java', '-cp', '/a b/one.jar:/two.jar'];
    expect(java('-Xms2G')).toEqual(['-Xms2G', '-Xmx6G', '-Xdock:name=Minecraft', ...rest]);
    // A minimum of 1 GB would be too much here.
    expect(java('-Xmx512M')).toEqual(['-Xmx512M', '-Xdock:name=Minecraft', ...rest]);
    expect(java('-XX:MaxHeapSize=8g')).toEqual(['-XX:MaxHeapSize=8g', '-Xdock:name=Minecraft', ...rest]);
    expect(java('-Xdock:name=Moss -XstartOnFirstThread "-Djava.library.path=/my natives"'))
      .toEqual(['-Xms1G', '-Xdock:name=Moss', '-XstartOnFirstThread', '-Djava.library.path=/my natives', '-Xmx6G', '-cp', '/a b/one.jar:/two.jar']);

    const flags: VersionJson = { ...modern, arguments: { jvm: ['-XX:-UseBASE64Intrinsics', '-Dkey=1', '-Dkey.more=1', '--sun-misc-unsafe-memory-access=allow', '--add-exports', 'a/b=c', '-cp', '${classpath}'] } };
    expect(java('-XX:+UseBASE64Intrinsics -Dkey=2 --sun-misc-unsafe-memory-access=deny --add-exports d/e=f -cp /mine.jar', flags)).toEqual([
      '-Xms1G', '-XX:+UseBASE64Intrinsics', '-Dkey=2', '--sun-misc-unsafe-memory-access=deny', '--add-exports', 'd/e=f', '-cp', '/mine.jar',
      '-Xmx6G', '-Xdock:name=Minecraft', '-Dkey.more=1', '--add-exports', 'a/b=c', '-cp', '/a b/one.jar:/two.jar',
    ]);
  });
  it('replaces its own game options with the ones the person typed', () => {
    const args = buildArguments(input(modern, { jvmArgs: '-Dx=1', gameArgs: '--username Kit --width=800 --extra "a b"', window: '1280x720' }));
    expect(args.slice(args.indexOf('Main'))).toEqual(['Main', '--username', 'Kit', '--accessToken', 'secret', '--width=800', '--height', '720', '--extra', 'a b']);
    expect(args.slice(0, 3)).toEqual(['-Xms1G', '-Dx=1', '-Xmx6G']);
    expect(optionValue(args, '--username')).toBe('Kit');
    expect(optionValue(args, '--width')).toBe('800');
    expect(optionValue(args, '--missing')).toBeUndefined();
    // Without Java options, Mojang's suggested ones still apply.
    expect(buildArguments(input(modern, { gameArgs: '--username Kit' }))).toContain('-XX:+UseZGC');
  });
  it('keeps Java and game options in the part they were typed for', () => {
    const args = buildArguments(input(modern, { jvmArgs: '--username Kit', gameArgs: '-Xmx2G' }));
    const main = args.indexOf('Main');
    expect(args.slice(0, main)).toEqual(expect.arrayContaining(['--username', 'Kit', '-Xmx6G']));
    expect(args.slice(main)).toEqual(['Main', '--username', 'mossbyte', '--accessToken', 'secret', '-Xmx2G']);
  });
  it('adds a tweak class after the one of the loader', () => {
    const forge: VersionJson = { ...legacy, minecraftArguments: '--username ${auth_player_name} --tweakClass Forge' };
    const args = buildArguments(input(forge, { gameArgs: '--tweakClass OptiFine --username Kit' }));
    expect(args.slice(args.indexOf('Main'))).toEqual(['Main', '--username', 'Kit', '--tweakClass', 'Forge', '--tweakClass', 'OptiFine']);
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

it('writes the command so a terminal reads the same arguments back', () => {
  const args = ['-Xmx6G', '-cp', '/a b/one.jar:/two.jar', '--name', "it's", '--xuid', '', '--userProperties', '{}', '[x]', `token:${TOKEN}:id`];
  expect(commandLines('/java 25/bin/java', args, 'darwin').join(' '))
    .toBe(`'/java 25/bin/java' -Xmx6G -cp '/a b/one.jar:/two.jar' --name 'it'\\''s' --xuid '' --userProperties '{}' '[x]' token:$auth_token:id`);
  expect(commandLines('C:\\Java\\java.exe', ['-cp', 'C:\\a.jar;C:\\b.jar', 'C:\\My Games\\', 'say "hi"', ''], 'win32').join(' '))
    .toBe('C:\\Java\\java.exe -cp "C:\\a.jar;C:\\b.jar" "C:\\My Games\\\\" "say \\"hi\\"" ""');
});

it('gives each parameter of a command a line, together with its value', () => {
  expect(commandLines('java', ['-Xms1G', '-Dos.name=x', '-p', '/m', '--add-opens', 'a/b=c', '-cp', '/a.jar', 'net.Main', '--demo', '--username', 'mossbyte', '--xuid', '', '--fml.mcVersion', '1.20.1', '--fullscreen'], 'linux'))
    .toEqual(['java', '-Xms1G', '-Dos.name=x', '-p /m', '--add-opens a/b=c', '-cp /a.jar', 'net.Main', '--demo', '--username mossbyte', "--xuid ''", '--fml.mcVersion 1.20.1', '--fullscreen']);
  expect(commandLines('java', ['-XstartOnFirstThread', 'net.Main', 'mossbyte', 'token'], 'linux')).toEqual(['java', '-XstartOnFirstThread', 'net.Main', 'mossbyte', 'token']);
});

it('gives folders and the token a name without changing what a command says', () => {
  const root = "/My Games (new)/Kit's";
  const names: [string, string?][] = [[TOKEN], ['$instance_path', `${root}/instances/moss`], ['$xlmc_path', root]];
  const command = commandLines(`${root}/java`, ['-cp', `${root}/a.jar:${root}/b.jar`, `-Dx=${root}/x`, '--gameDir', `${root}/instances/moss/game`, `${root}-old/c`, `/mnt${root}/d`, '--session', `token:${TOKEN}:id`], 'darwin').join(' ');
  const parts = nameParts(command, names, 'darwin');
  expect(parts.map((p) => (typeof p === 'string' ? p : p.name)).join('')).toBe(
    `'$xlmc_path/java' -cp '$xlmc_path/a.jar:$xlmc_path/b.jar' '-Dx=$xlmc_path/x' --gameDir '$instance_path/game' '/My Games (new)/Kit'\\''s-old/c' '/mnt/My Games (new)/Kit'\\''s/d' --session token:$auth_token:id`,
  );
  expect(parts).toContainEqual({ name: TOKEN, path: undefined });
  expect(parts.map((p) => (typeof p === 'string' ? p : p.path ?? p.name)).join('')).toBe(command);

  const windows = nameParts(commandLines('C:\\x\\java.exe', ['-cp', 'C:\\x\\a.jar;C:\\x\\b.jar'], 'win32').join(' '), [['$xlmc_path', 'C:\\x']], 'win32');
  expect(windows.map((p) => (typeof p === 'string' ? p : p.name)).join('')).toBe('$xlmc_path\\java.exe -cp "$xlmc_path\\a.jar;$xlmc_path\\b.jar"');
});

it('splits arguments like a shell', () => {
  expect(splitArguments(`-Da=1  -Dpath="C:\\My Games" '-Dq=a b'`)).toEqual(['-Da=1', '-Dpath=C:\\My Games', '-Dq=a b']);
  expect(splitArguments('   ')).toEqual([]);
});
