import { spawn, type ChildProcess } from 'node:child_process';
import { createServer as listen } from 'node:net';
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import type { LogLine, ServerSession } from '@shared/types';
import { javaEnv, startProblem } from './java';
import { LogReader } from './logs';
import { prepareServer } from './server-install';
import { getServer, patchServer, serverDir, serverOptions } from './servers';

interface Run {
  session: ServerSession;
  abort: AbortController;
  child?: ChildProcess;
  /** Whether the person asked it to close. */
  asked?: boolean;
  /** Resolves when nothing of it runs any more. */
  over: Promise<void>;
}

/** Every version says this once players can join. */
const READY = /^Done \([^)]*\)! For help, type/;
const JOINED = /^(\w{1,16})(?: \(formerly known as \w{1,16}\))? joined the game$/;
const LEFT = /^(\w{1,16}) left the game$/;

/** Who is playing after a line of the log. A chat message has its writer's name in front, so it can't pretend to be one. */
export function playersAfter(players: string[], text: string): string[] {
  const joined = JOINED.exec(text)?.[1];
  if (joined) return players.includes(joined) ? players : [...players, joined];
  const left = LEFT.exec(text)?.[1];
  return left && players.includes(left) ? players.filter((p) => p !== left) : players;
}

/** What a home network gives out. Other private addresses are more often from a VPN or a virtual machine. */
const HOME = [/^192\.168\./, /^10\./, /^172\.(1[6-9]|2\d|3[01])\./];

/** The addresses other computers on the same network can use, the most likely one first. */
export function lanAddresses(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): string[] {
  const rank = (address: string) => HOME.findIndex((h) => h.test(address));
  return Object.values(interfaces)
    .flatMap((list) => list ?? [])
    .filter((i) => i.family === 'IPv4' && !i.internal && rank(i.address) !== -1)
    .map((i) => i.address)
    .sort((a, b) => rank(a) - rank(b));
}

const portFree = (port: number) =>
  new Promise<boolean>((resolve) => {
    const probe = listen();
    probe.once('error', (error: NodeJS.ErrnoException) => resolve(error.code !== 'EADDRINUSE'));
    probe.listen(port, () => probe.close(() => resolve(true)));
  });

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const time = () => new Date().toTimeString().slice(0, 8);
const wait = (ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms));

/** Runs servers and keeps track of them. */
export class ServerRunner {
  private readonly runs = new Map<string, Run>();

  constructor(
    private readonly on: {
      /** Moved says whether it is in another phase than before. */
      session: (session: ServerSession, moved: boolean) => void;
      log: (id: string, line: LogLine) => void;
    },
  ) {}

  get sessions(): ServerSession[] {
    return [...this.runs.values()].map((r) => r.session);
  }

  get active(): ServerSession[] {
    return this.sessions.filter((s) => s.phase !== 'ended');
  }

  isActive(id: string): boolean {
    return this.active.some((s) => s.serverId === id);
  }

  /** Forgets how the last run of a deleted server went. */
  forget(id: string) {
    this.runs.delete(id);
  }

  private update(run: Run, patch: Partial<ServerSession>) {
    const { phase } = run.session;
    run.session = { ...run.session, ...patch };
    this.on.session(run.session, run.session.phase !== phase);
  }

  private note(run: Run, text: string, level: LogLine['level'] = 'INFO') {
    this.on.log(run.session.serverId, { time: time(), level, text });
  }

  /** Resolves once the server's process runs, which is before players can join. */
  async start(id: string, verify: boolean): Promise<void> {
    const server = getServer(id);
    if (this.isActive(id)) return;
    let ended = () => {};
    const run: Run = {
      abort: new AbortController(),
      over: new Promise((resolve) => (ended = resolve)),
      session: { serverId: id, phase: 'preparing', begun: Date.now(), title: 'Getting ready', pct: 0, port: 0, addresses: [], players: [] },
    };
    this.runs.set(id, run);
    this.on.session(run.session, true);
    try {
      const { signal } = run.abort;
      const { port } = await serverOptions(id);
      this.update(run, { port });
      const dir = serverDir(id);
      let step = '';
      const prepared = await prepareServer(server, dir, {
        signal,
        verify,
        onProgress: (title, pct) => {
          if (title !== step) this.note(run, (step = title));
          this.update(run, { title, pct });
        },
      });
      signal.throwIfAborted();
      if (!(await portFree(port))) {
        throw new Error(`Another program already uses port ${port}. That can be a server that is still running. Close it, or change the port in Options.`);
      }
      signal.throwIfAborted();
      await patchServer(id, { loaderVersion: prepared.loaderVersion, javaMajor: prepared.javaMajor, lastStarted: Date.now() });
      this.note(run, `Java ${prepared.javaMajor}, ${server.ram} GB`);
      await this.spawn(run, prepared.java, prepared.args, dir, ended);
    } catch (error) {
      if (!run.abort.signal.aborted) {
        this.note(run, message(error), 'ERROR');
        this.update(run, { phase: 'ended', error: message(error) });
      } else this.update(run, { phase: 'ended' });
      ended();
    }
  }

  private spawn(run: Run, java: string, args: string[], cwd: string, ended: () => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(java, args, { cwd, env: javaEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      // Writing to a server that has just closed fails, and it says so itself.
      child.stdin.on('error', () => {});
      child.once('error', (error: NodeJS.ErrnoException) => reject(new Error(startProblem(error))));
      child.once('spawn', () => {
        run.child = child;
        this.update(run, { phase: 'starting', title: 'Loading the world', pct: 100 });
        resolve();
      });
      for (const stream of [child.stdout, child.stderr]) {
        const reader = new LogReader((line) => this.line(run, line));
        stream.setEncoding('utf8').on('data', (chunk: string) => reader.write(chunk)).on('end', () => reader.end());
      }
      child.once('close', (code) => {
        if (run.session.phase === 'preparing') return;
        this.closed(run, code);
        ended();
      });
    });
  }

  private line(run: Run, line: LogLine) {
    this.on.log(run.session.serverId, line);
    const { phase, players } = run.session;
    if (phase === 'starting' && READY.test(line.text)) this.update(run, { phase: 'running', title: '', startedAt: Date.now(), addresses: lanAddresses() });
    const now = playersAfter(players, line.text);
    if (now !== players) this.update(run, { players: now });
  }

  private closed(run: Run, code: number | null) {
    const { phase } = run.session;
    // A server that gives up while it starts often says why and then closes as if all went well.
    const error =
      run.asked ? undefined
      : phase === 'starting' ? 'The server closed before it was ready. The console shows why.'
      : code !== 0 ? `The server stopped unexpectedly, with exit code ${code ?? 'unknown'}.` : undefined;
    this.note(run, run.asked ? 'Server stopped' : `Server closed, exit code ${code ?? 'unknown'}`, error ? 'ERROR' : 'INFO');
    this.update(run, { phase: 'ended', players: [], error });
  }

  /** Types a command into the server's console. */
  command(id: string, text: string) {
    const run = this.runs.get(id);
    // The console wants commands without the slash that the chat needs.
    const line = text.replace(/[\r\n]+/g, ' ').trim().replace(/^\//, '');
    if (!line) return;
    if (!run?.child?.stdin?.writable || run.session.phase === 'ended') throw new Error("The server isn't running.");
    if (line.toLowerCase() === 'stop') return this.stop(id);
    this.note(run, `> ${line}`);
    run.child.stdin.write(`${line}\n`);
  }

  /** Lets a server save and close. One that is still loading does it when it is ready. */
  stop(id: string) {
    const run = this.runs.get(id);
    if (!run || run.asked) return;
    const { phase } = run.session;
    if (phase === 'preparing') return run.abort.abort(new Error('Cancelled'));
    if (phase !== 'starting' && phase !== 'running') return;
    run.asked = true;
    this.note(run, '> stop');
    run.child?.stdin?.write('stop\n');
    this.update(run, { phase: 'stopping', title: 'Saving the world' });
  }

  /** Ends a server at once. What it hasn't saved is lost. */
  kill(id: string) {
    const run = this.runs.get(id);
    if (!run?.child || run.session.phase === 'ended') return;
    run.asked = true;
    run.child.kill('SIGKILL');
  }

  /** Stops every server and waits until they are closed. One that doesn't manage it in time is ended. */
  async stopAll(limit = 90_000): Promise<void> {
    const ids = this.active.map((s) => s.serverId);
    const runs = ids.map((id) => this.runs.get(id)!);
    const over = Promise.all(runs.map((r) => r.over)).then(() => {});
    ids.forEach((id) => this.stop(id));
    await Promise.race([over, wait(limit)]);
    this.active.forEach((s) => this.kill(s.serverId));
    await Promise.race([over, wait(5000)]);
  }
}
