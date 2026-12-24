import { fileURLToPath } from 'node:url';
import { run } from './run';
import { serve } from './serve';
import { startBackground } from './start';

let served = false;

/** Reads something that isn't to be seen. At a keyboard it is typed without showing it, and otherwise it is what was piped in. */
async function secret(question: string): Promise<string> {
  const { stdin } = process;
  if (!stdin.isTTY) {
    let piped = '';
    for await (const chunk of stdin.setEncoding('utf8')) piped += chunk;
    return piped.trim();
  }
  process.stderr.write(question);
  return new Promise((done, fail) => {
    let typed = '';
    const end = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', read);
      process.stderr.write('\n');
    };
    const read = (chunk: string) => {
      for (const key of chunk) {
        // Enter, and Ctrl+D, end it. Ctrl+C calls it off.
        if (key === '\r' || key === '\n' || key === '\u0004') return end(), done(typed.trim());
        if (key === '\u0003') return end(), fail(new Error('No key was given.'));
        typed = key === '\u007f' || key === '\b' ? typed.slice(0, -1) : typed + key;
      }
    };
    stdin.setRawMode(true);
    stdin.setEncoding('utf8').resume().on('data', read);
  });
}

// Typed after "xlmc". The version and the client ID are filled in when this is built.
const code = await run(
  process.argv.slice(2),
  {
    out: (text) => console.log(text),
    err: (text) => console.error(text),
    env: process.env,
    cwd: process.cwd(),
    secret,
    interrupted: (listener) => {
      process.once('SIGINT', listener);
      return () => process.off('SIGINT', listener);
    },
    // The whole of xlmc is this one file, so the launcher in the background is the same file run again.
    start: (dir) => startBackground(fileURLToPath(import.meta.url), dir),
    serve: async (dir) => {
      served = true;
      const stop = new AbortController();
      for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stop.abort());
      // One thing that goes wrong shouldn't end the launcher for everything else that is going on.
      process.on('uncaughtException', (error) => console.error(error));
      process.on('unhandledRejection', (error) => console.error(error));
      const seconds = Number(process.env.XLMC_IDLE_SECONDS);
      await serve({
        dir,
        version: __XLMC_VERSION__,
        clientId: __XLMC_CLIENT_ID__,
        idle: seconds > 0 ? seconds * 1000 : undefined,
        // In the background this goes to a file, where it helps to see when.
        say: (text) => console.error(process.stderr.isTTY ? text : `${new Date().toISOString()} ${text}`),
        signal: stop.signal,
      });
    },
  },
  __XLMC_VERSION__,
);

// A game that is still running would keep a launcher that has stopped from ending.
if (served) process.exit(code);
process.exitCode = code;
