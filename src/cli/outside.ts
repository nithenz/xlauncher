import { spawn } from 'node:child_process';
import os from 'node:os';
import { dirname } from 'node:path';
import type { Events } from '@shared/types';
import type { Outside } from '../main/service';

const HERE = process.platform;

/**
 * Runs a program that the system brings along, and resolves when it has done its part. Some hand
 * over to another program and end with a number that says nothing, so that is only looked at when asked.
 */
function system(command: string, args: string[], { input, strict = true, missing }: { input?: string; strict?: boolean; missing: string }): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { stdio: [input === undefined ? 'ignore' : 'pipe', 'ignore', 'ignore'], windowsHide: true });
    child.once('error', (error: NodeJS.ErrnoException) => fail(new Error(error.code === 'ENOENT' ? missing : `Couldn't run ${command}: ${error.message}`)));
    child.once('close', (code) => (code === 0 || !strict ? done() : fail(new Error(`${command} couldn't do that. It ended with ${code}.`))));
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

const NO_DESKTOP = "There is no desktop here to open that on. The XLauncher window can, when it is open.";

async function open(target: string): Promise<void> {
  if (HERE === 'darwin') return system('open', [target], { missing: NO_DESKTOP });
  // Explorer ends with 1 even when it opened the folder.
  if (HERE === 'win32') return system('explorer.exe', [target], { strict: false, missing: NO_DESKTOP });
  return system('xdg-open', [target], { missing: NO_DESKTOP });
}

async function reveal(path: string): Promise<void> {
  if (HERE === 'darwin') return system('open', ['-R', path], { missing: NO_DESKTOP });
  if (HERE === 'win32') return system('explorer.exe', [`/select,${path}`], { strict: false, missing: NO_DESKTOP });
  // There is no one way to select a file on Linux, so this opens the folder it is in.
  return system('xdg-open', [dirname(path)], { missing: NO_DESKTOP });
}

async function browse(url: string): Promise<void> {
  if (HERE === 'win32') return system('rundll32.exe', ['url.dll,FileProtocolHandler', url], { strict: false, missing: NO_DESKTOP });
  return open(url);
}

async function copy(text: string): Promise<void> {
  const missing = 'There is no clipboard here to copy that to.';
  if (HERE === 'darwin') return system('pbcopy', [], { input: text, missing });
  if (HERE === 'win32') return system('clip.exe', [], { input: text, missing });
  for (const [command, ...args] of [['wl-copy'], ['xclip', '-selection', 'clipboard'], ['xsel', '--clipboard', '--input']] as const) {
    if (await system(command, args, { input: text, missing }).then(() => true, () => false)) return;
  }
  throw new Error(missing);
}

/** What the launcher gets from the computer when xlmc runs it by itself, without the desktop app and its window. */
export function outside(given: {
  dir: string;
  version: string;
  clientId: string;
  emit<K extends keyof Events>(name: K, payload: Events[K]): void;
}): Outside {
  return {
    ...given,
    // Node has no keychain. Sign-ins made here are kept in the accounts file instead, which only its owner can read.
    vault: {
      available: () => false,
      lock: () => {
        throw new Error('There is no keychain here.');
      },
      unlock: () => {
        throw new Error('There is no keychain here.');
      },
    },
    keepOpen: true,
    describe: async () => ({
      label: given.version,
      about: [
        ['Version', given.version],
        ['Build', 'xlmc, without a window'],
        ['Node.js', process.versions.node],
        ['System', `${os.type()} ${os.release()} · ${process.arch}`],
        ['Memory', `${Math.round(os.totalmem() / 1024 ** 3)} GB`],
      ],
    }),
    // Drawing takes the desktop app. The account gets its face the next time that renews the sign-in.
    drawFace: async () => undefined,
    settingsChanged: () => {},
    activityChanged: () => {},
    open,
    reveal,
    browse,
    copy,
  };
}
