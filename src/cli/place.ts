import { homedir } from 'node:os';
import { join } from 'node:path';

/** Where Electron keeps the data of every app on this computer. */
function appData(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support');
  if (platform === 'win32') return env.APPDATA || join(home, 'AppData', 'Roaming');
  return env.XDG_CONFIG_HOME || join(home, '.config');
}

/** The launcher's data folder, chosen the way src/main/index.ts chooses it. A development build has its own. */
export function dataDir(
  options: { data?: string; dev?: boolean },
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  return options.data || env.XLAUNCHER_DATA || join(appData(env, platform, home), options.dev ? 'XLauncher Dev' : 'XLauncher');
}
