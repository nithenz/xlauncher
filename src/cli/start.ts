import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** What the launcher writes while it runs in the background, where nobody sees its output. */
export const BACKGROUND_LOG = 'background.log';
/** The log starts over once it is this long. A start adds a line or two. */
const LOG_LIMIT = 256 * 1024;
/** How long the launcher stays in the background after the last thing went on. XLMC_IDLE_SECONDS changes it. */
const IDLE_SECONDS = 60;

/**
 * Starts "xlmc serve" on a data folder as a process of its own, which outlives this one. It stops by
 * itself when nothing goes on any more. Returns right away: whether it came up shows when it answers.
 */
export function startBackground(script: string, dir: string, env: NodeJS.ProcessEnv = process.env): void {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, BACKGROUND_LOG);
  const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  // Added to, and not started over: several commands can start one at the same moment, and all but one find the folder taken.
  const log = openSync(file, size > LOG_LIMIT ? 'w' : 'a');
  try {
    spawn(process.execPath, [script, 'serve', '--data', dir], {
      // Its own folder, and not the one the command was typed in, which may be gone before it stops.
      cwd: dir,
      detached: true,
      stdio: ['ignore', log, log],
      windowsHide: true,
      env: { ...env, XLMC_IDLE_SECONDS: env.XLMC_IDLE_SECONDS || String(IDLE_SECONDS) },
    }).unref();
  } finally {
    closeSync(log);
  }
}
