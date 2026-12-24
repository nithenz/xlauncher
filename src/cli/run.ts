import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Client, NotRunning } from './client';
import { COMMON, OPTIONS, SECTIONS, UsageError, type Command, type Context, type Io, type OptionName } from './commands';
import { dataDir } from './place';
import { BACKGROUND_LOG } from './start';

/** How a run ended, as the number the shell gets. */
export const EXIT = { done: 0, failed: 1, usage: 2, notRunning: 3 } as const;

const COMMANDS = new Map<string, Command>(SECTIONS.flatMap(([, commands]) => Object.entries(commands)));
/** Both forms of a word work: "xlmc instances" and "xlmc instance list" are the same. */
const PLURALS: Record<string, string> = { instances: 'instance', worlds: 'world', versions: 'version', accounts: 'account' };

const usage = (name: string, { args }: Command) => `xlmc ${name}${args ? ` ${args}` : ''}`;

/** Whether as many things were typed as the command takes. */
function fits(command: Command, args: string[]): boolean {
  const takes = command.args?.split(' ') ?? [];
  const needed = takes.filter((part) => part.startsWith('<')).length;
  const most = takes.at(-1)?.endsWith('...') ? Infinity : takes.length;
  return args.length >= needed && args.length <= most;
}

/** Finds the command at the start of what was typed. */
function find(typed: string[]): { name: string; command: Command; args: string[] } | undefined {
  const [first = '', second, ...more] = typed;
  const group = Object.hasOwn(PLURALS, first) ? PLURALS[first]! : first;
  const rest = typed.slice(1);
  // A few commands are three words, "studio key set", next to a shorter one, "studio key".
  const three = more.length ? COMMANDS.get(`${group} ${second} ${more[0]}`) : undefined;
  if (three) return { name: `${group} ${second} ${more[0]}`, command: three, args: more.slice(1) };
  const two = second === undefined ? undefined : COMMANDS.get(`${group} ${second}`);
  if (two) return { name: `${group} ${second}`, command: two, args: more };
  const one = COMMANDS.get(group);
  if (one) return { name: group, command: one, args: rest };
  // A group by itself stands for its list, "xlmc worlds <instance>", or for what it shows when it has no list.
  const list = COMMANDS.get(`${group} list`);
  if (list && fits(list, rest)) return { name: `${group} list`, command: list, args: rest };
  const show = COMMANDS.get(`${group} show`);
  return show && !list && !rest.length ? { name: `${group} show`, command: show, args: rest } : undefined;
}

function optionLines(options: Partial<Record<OptionName, string>>): string[] {
  const rows = Object.entries(options).map(([name, about]) => {
    const [, value = '', rest = about] = /^(<[^>]+>) (.*)$/s.exec(about) ?? [];
    const { short } = OPTIONS[name as OptionName] as { short?: string };
    return [`${short ? `-${short}, ` : ''}--${name}${value ? ` ${value}` : ''}`, rest] as const;
  });
  const width = Math.max(0, ...rows.map(([flag]) => flag.length));
  return rows.map(([flag, about]) => `  ${flag.padEnd(width)}  ${about}`);
}

function help(version: string): string {
  const width = Math.max(...[...COMMANDS].map(([name, command]) => usage(name, command).length - 5));
  return [
    `xlmc ${version} drives XLauncher on this computer. When the app isn't open, it runs the same launcher`,
    'in the background, without a window, on the same data.',
    '',
    'Usage: xlmc <command> [options]',
    ...SECTIONS.flatMap(([title, commands]) => [
      '',
      `${title}:`,
      ...Object.entries(commands).map(([name, command]) => `  ${usage(name, command).slice(5).padEnd(width)}  ${command.about.split('. ')[0]}`),
    ]),
    '',
    'Options for every command:',
    ...optionLines(COMMON),
    '',
    'An instance is named by its id, or by its name when no other has the same one.',
    '"xlmc <command> --help" says more about one command.',
  ].join('\n');
}

function commandHelp(name: string, command: Command): string {
  return [
    `Usage: ${usage(name, command)}${command.options ? ' [options]' : ''}`,
    '',
    `${command.about}.`,
    ...(command.options ? ['', ...optionLines(command.options)] : []),
  ].join('\n');
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** How long a launcher that was just started may take to answer. */
const START_LIMIT = 30_000;

/**
 * Connects to the launcher that works on a data folder. When none does, one is started in the
 * background, without a window, unless that isn't wanted.
 */
async function reach(dir: string, io: Io, mayStart: boolean): Promise<Client> {
  try {
    return await Client.connect(dir);
  } catch (error) {
    if (!(error instanceof NotRunning) || !mayStart || !io.start) throw error;
  }
  io.err("XLauncher isn't open, so xlmc runs it in the background, without a window.");
  await io.start(dir);
  for (const end = Date.now() + START_LIMIT; ;) {
    try {
      return await Client.connect(dir);
    } catch (error) {
      if (!(error instanceof NotRunning)) throw error;
      if (Date.now() > end) throw new Error(`XLauncher didn't start in the background. ${join(dir, BACKGROUND_LOG)} may say why.`);
    }
    await pause(50);
  }
}

/** Runs one command line, without the "xlmc" at its start. Resolves to how it ended. */
export async function run(argv: string[], io: Io, version: string): Promise<number> {
  let client: Client | undefined;
  try {
    let parsed;
    try {
      parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
    } catch (error) {
      throw new UsageError(message(error));
    }
    const { values: options, positionals } = parsed;
    if (options.version) return io.out(version), EXIT.done;
    const found = find(positionals);
    if (!found) {
      if (positionals.length && !options.help && positionals[0] !== 'help') throw new UsageError(`There is no command called ${positionals.join(' ')}. "xlmc --help" lists them.`);
      return io.out(help(version)), EXIT.done;
    }
    const { command } = found;
    if (options.help) return io.out(commandHelp(found.name, command)), EXIT.done;
    const taken = { ...COMMON, ...command.options };
    const stray = (Object.keys(options) as OptionName[]).find((name) => !(name in taken));
    if (stray) throw new UsageError(`--${stray} doesn't go with "xlmc ${found.name}".`);
    if (!fits(command, found.args)) throw new UsageError(`Usage: ${usage(found.name, command)}`);

    const dir = resolve(io.cwd, dataDir(options, io.env));
    if (command.serves) {
      if (!io.serve) throw new Error("This xlmc can't run the launcher itself.");
      await io.serve(dir);
      return EXIT.done;
    }
    client = await reach(dir, io, !options['no-start']);
    const context: Context = {
      client, api: client.api, args: found.args, options, io, failed: false,
      path: (typed) => resolve(io.cwd, typed),
    };
    const result = await command.run(context);
    const text = result === undefined ? '' : options.json || !command.show ? JSON.stringify(result, null, 2) : command.show(result, context);
    if (text) io.out(text);
    return context.failed ? EXIT.failed : EXIT.done;
  } catch (error) {
    if (error instanceof NotRunning) {
      io.err(`xlmc: XLauncher isn't running, and wasn't started.\n      It was looked for in ${error.dir}.`);
      return EXIT.notRunning;
    }
    io.err(`xlmc: ${message(error)}`);
    return error instanceof UsageError ? EXIT.usage : EXIT.failed;
  } finally {
    client?.close();
  }
}
