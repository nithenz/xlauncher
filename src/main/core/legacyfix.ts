import { join } from 'node:path';
import type { RemoteFile } from './http';
import type { VersionJson } from './meta';
import { paths } from './paths';
import { host, type Target } from './platform';

/** LegacyFix by BetaCraft (GPL-3.0). It is downloaded from them and never shipped with the launcher. */
const VERSION = '26.11.2';
const NAME = `legacyfix-${VERSION}.jar`;
/** What it would be called in a version file. */
export const LEGACYFIX = `uk.betacraft:legacyfix:${VERSION}`;

/** What it also does by default, but has nothing to do with the picture. */
const LEFT_OUT = [
  // Sends the game's web requests through LegacyFix.
  'proxy.disable', 'level-proxy.disable',
  // Edits the files of other launchers.
  'launcher.disable',
  // Saves worlds less often.
  'autosave.disable',
  // Turns game controllers off.
  'disable-controllers.disable',
  // Empties these folders in the game folder. The launcher puts the sounds there.
  'keep-resources', 'keep-assets',
];

/**
 * Minecraft before 1.6 draws inside an old Java window, where Macs with an Apple chip mix up red and
 * blue. LegacyFix gives the game a window of its own, the way later versions have one. Mojang starts
 * exactly the versions with that old window through its launch wrapper.
 *
 * The version has to be Mojang's own: Forge also uses the wrapper for later ones.
 */
export const swapsColors = (vanilla: VersionJson, computer: Pick<Target, 'os' | 'arch'> = host) =>
  computer.os === 'osx' && computer.arch === 'arm64' && vanilla.mainClass === 'net.minecraft.launchwrapper.Launch';

export const legacyFix = (): RemoteFile => ({
  urls: [`https://github.com/betacraftuk/legacyfix/releases/download/${VERSION}/${NAME}`],
  path: join(paths.libraries, 'uk', 'betacraft', 'legacyfix', VERSION, NAME),
  sha1: '9697c267a6fd900d73e6017cfc920b52681b55a2',
  size: 1084666,
});

/** The Java options that put it in the game. */
export const legacyFixOptions = (path: string) => [`-javaagent:${path}`, ...LEFT_OUT.map((name) => `-Dlf.${name}`)];
