import { run } from './run';

// Typed after "xlmc". The version is filled in when this is built.
process.exitCode = await run(
  process.argv.slice(2),
  {
    out: (text) => console.log(text),
    err: (text) => console.error(text),
    env: process.env,
    cwd: process.cwd(),
  },
  __XLMC_VERSION__,
);
