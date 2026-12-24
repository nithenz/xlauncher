import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CODES, ENDPOINT_FILE, EVENT, HELLO, LEAVE, PROTOCOL, WATCH,
  type Endpoint, type EventMessage, type Hello, type Leave, type Request, type Response,
} from '@shared/control';

export interface ControlOptions {
  /** The launcher's data folder. The endpoint file goes here, and so does the socket when its path is short enough. */
  dir: string;
  /** The launcher's version. */
  version: string;
  /** Whether this launcher is the desktop app. */
  window: boolean;
  /** The methods a program may call. */
  methods: readonly string[];
  /** The events a program may watch. */
  events: readonly string[];
  call(method: string, args: unknown[]): Promise<unknown>;
  /**
   * For a launcher that makes way when the desktop app opens. Resolves to what is going on that
   * leaving would cut off. When that is nothing, the launcher has to stop right after.
   */
  leave?(): Promise<string[]>;
}

/** The path of a Unix socket has to fit in about a hundred bytes. */
const PATH_LIMIT = 100;
/** No request comes near this. A program that sends a longer line is cut off. */
const LINE_LIMIT = 1024 ** 2;
/** How much may wait for a program to read it. One that falls further behind is cut off, because it would only fall further. */
const BACKLOG_LIMIT = 16 * 1024 ** 2;
/** Starting takes a moment. A lock that is older than this was left by a launcher that was killed halfway. */
const LOCK_AGE = 10_000;

interface Client {
  greeted: boolean;
  watching?: Set<string> | 'all';
}

/** A request the launcher doesn't even try. */
class Refusal extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
  }
}

/** Another launcher is already working on this data folder. */
export class Taken extends Error {
  constructor(readonly endpoint: Endpoint) {
    super('Another XLauncher is already using this data folder.');
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

function sameText(a: string, b: string): boolean {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
}

async function readEndpoint(dir: string): Promise<Endpoint | undefined> {
  try {
    const endpoint = JSON.parse(await readFile(join(dir, ENDPOINT_FILE), 'utf8')) as Endpoint;
    return isRecord(endpoint) && typeof endpoint.socket === 'string' ? endpoint : undefined;
  } catch {
    return undefined;
  }
}

/** Whether a launcher is listening there. The file alone doesn't say: it stays behind when a launcher is killed. */
export function answers(socket: string): Promise<boolean> {
  return new Promise((done) => {
    const trying = connect(socket);
    const finish = (yes: boolean) => {
      clearTimeout(late);
      trying.destroy();
      done(yes);
    };
    const late = setTimeout(() => finish(false), 2000);
    trying.once('connect', () => finish(true));
    trying.once('error', () => finish(false));
  });
}

/**
 * Asks the launcher without a window to make way. Resolves to whether it is leaving, and to what
 * keeps it when it isn't. One that can't be reached any more has left.
 */
export function askToLeave(endpoint: Endpoint): Promise<Leave> {
  return new Promise((done) => {
    const asking = connect(endpoint.socket);
    let text = '';
    const finish = (leave: Leave) => {
      clearTimeout(late);
      asking.destroy();
      done(leave);
    };
    const late = setTimeout(() => finish({ left: false, busy: ["It doesn't answer."] }), 10_000);
    asking.setEncoding('utf8');
    asking.once('connect', () => {
      asking.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: HELLO, params: { token: endpoint.token } } satisfies Request)}\n`);
      asking.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: LEAVE } satisfies Request)}\n`);
    });
    asking.on('data', (chunk: string) => {
      text += chunk;
      for (const line of text.split('\n').slice(0, -1)) {
        try {
          const reply = JSON.parse(line) as { id?: unknown; result?: Leave; error?: { message: string } };
          // Turned away at the hello: the file was of another launcher than the one that is listening now.
          if (reply.id === 1 && reply.error) return finish({ left: false, busy: ["It doesn't take this launcher's word."] });
          if (reply.id !== 2) continue;
          return finish(reply.result ?? { left: false, busy: [reply.error?.message ?? "It can't be asked to make way."] });
        } catch {
          // Not for us.
        }
      }
    });
    asking.once('error', () => finish({ left: true, busy: [] }));
    asking.once('close', () => finish({ left: true, busy: [] }));
  });
}

/** Resolves to whether nothing is listening there any more, at the latest after the given time. */
export async function gone(endpoint: Endpoint, within = 10_000): Promise<boolean> {
  const end = Date.now() + within;
  while (await answers(endpoint.socket)) {
    if (Date.now() > end) return false;
    await pause(50);
  }
  return true;
}

/** Lets other programs on this computer call the launcher. The messages are described in shared/control.ts. */
export class Control {
  private server?: Server;
  private endpoint?: Endpoint;
  private readonly clients = new Map<Socket, Client>();

  constructor(private readonly options: ControlOptions) {}

  private get file(): string {
    return join(this.options.dir, ENDPOINT_FILE);
  }

  /** How many programs are connected right now. */
  get connected(): number {
    return this.clients.size;
  }

  /**
   * Launchers that start, and stop, at the same moment go one after the other through here. Without
   * it two could both find the folder free, or one could clear away what the next has just put there.
   */
  private async alone<T>(work: () => Promise<T>): Promise<T> {
    const lock = join(this.options.dir, 'control.lock');
    await mkdir(this.options.dir, { recursive: true });
    for (;;) {
      try {
        await mkdir(lock);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const made = await stat(lock).then((s) => s.mtimeMs, () => Date.now());
        if (Date.now() - made > LOCK_AGE) await rmdir(lock).catch(() => {});
        else await pause(20);
      }
    }
    try {
      return await work();
    } finally {
      await rmdir(lock).catch(() => {});
    }
  }

  /**
   * Makes this the launcher that works on the data folder: starts listening and writes the endpoint
   * file. Fails with Taken when another launcher is, and leaves that one as it is.
   */
  async start(): Promise<Endpoint> {
    const { dir, version, window } = this.options;
    const windows = process.platform === 'win32';
    const name = `xlauncher-${randomBytes(8).toString('hex')}`;
    const inData = join(dir, 'control.sock');
    const socket = windows ? `\\\\.\\pipe\\${name}` : Buffer.byteLength(inData) <= PATH_LIMIT ? inData : join(tmpdir(), `${name}.sock`);
    return this.alone(async () => {
      const other = await readEndpoint(dir);
      if (other && (await answers(other.socket))) throw new Taken(other);
      try {
        // One can be left from a launcher that was killed. Nobody is listening on it, or this would have stopped above.
        if (!windows) await rm(socket, { force: true });
        const server = createServer((connection) => this.accept(connection));
        this.server = server;
        await new Promise<void>((done, fail) => {
          server.once('error', fail);
          server.listen(socket, () => {
            server.off('error', fail);
            done();
          });
        });
        server.on('error', () => {});
        if (!windows) await chmod(socket, 0o600);
        const endpoint: Endpoint = { protocol: PROTOCOL, socket, token: randomBytes(32).toString('hex'), pid: process.pid, version, window };
        // Written under another name first, so a program never reads half of it.
        const temp = `${this.file}.${randomBytes(4).toString('hex')}.tmp`;
        await writeFile(temp, JSON.stringify(endpoint, null, 2), { mode: 0o600 });
        await rename(temp, this.file).catch(async (error: unknown) => {
          await rm(temp, { force: true });
          throw error;
        });
        this.endpoint = endpoint;
        return endpoint;
      } catch (error) {
        await this.close();
        throw error;
      }
    });
  }

  private async close(): Promise<void> {
    const { server } = this;
    this.server = undefined;
    for (const socket of this.clients.keys()) socket.destroy();
    this.clients.clear();
    if (server?.listening) await new Promise<void>((done) => server.close(() => done()));
  }

  async stop(): Promise<void> {
    const { endpoint } = this;
    this.endpoint = undefined;
    await this.close();
    if (!endpoint) return;
    await this.alone(async () => {
      // The next launcher may have started already. What is there now is its own then.
      if ((await readEndpoint(this.options.dir))?.token !== endpoint.token) return;
      await rm(this.file, { force: true });
      if (process.platform !== 'win32') await rm(endpoint.socket, { force: true });
    }).catch(() => {});
  }

  /** Tells every program that watches this event. */
  emit(name: string, payload: unknown): void {
    let line: string | undefined;
    for (const [socket, { watching }] of this.clients) {
      if (!watching || (watching !== 'all' && !watching.has(name))) continue;
      line ??= `${JSON.stringify({ jsonrpc: '2.0', method: EVENT, params: { name, payload } } satisfies EventMessage)}\n`;
      this.write(socket, line);
    }
  }

  private write(socket: Socket, line: string): void {
    if (socket.destroyed) return;
    if (socket.writableLength > BACKLOG_LIMIT) return void socket.destroy();
    socket.write(line);
  }

  private accept(socket: Socket): void {
    const client: Client = { greeted: false };
    this.clients.set(socket, client);
    let waiting = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      waiting += chunk;
      let end: number;
      while ((end = waiting.indexOf('\n')) >= 0) {
        const line = waiting.slice(0, end).trim();
        waiting = waiting.slice(end + 1);
        if (line.length > LINE_LIMIT) return void socket.destroy();
        if (line) void this.handle(socket, client, line);
      }
      if (waiting.length > LINE_LIMIT) socket.destroy();
    });
    socket.on('error', () => {});
    socket.on('close', () => this.clients.delete(socket));
  }

  private async handle(socket: Socket, client: Client, line: string): Promise<void> {
    const send = (message: Response) => this.write(socket, `${JSON.stringify(message)}\n`);
    let request: Request;
    try {
      request = JSON.parse(line) as Request;
    } catch {
      return send({ jsonrpc: '2.0', id: null, error: { code: CODES.parse, message: "That isn't JSON." } });
    }
    const id = isRecord(request) ? request.id : undefined;
    const idFits = id === undefined || id === null || typeof id === 'string' || typeof id === 'number';
    if (!isRecord(request) || typeof request.method !== 'string' || !idFits) {
      return send({ jsonrpc: '2.0', id: null, error: { code: CODES.invalid, message: "That isn't a request." } });
    }
    // Without an id, no answer is wanted.
    const reply = (message: Response) => void (id !== undefined && send(message));
    try {
      const result = await this.answer(client, request.method, request.params);
      // "Nothing" has to be said out loud, or the answer would have no result at all.
      reply({ jsonrpc: '2.0', id: id ?? null, result: result ?? null });
    } catch (error) {
      const code = error instanceof Refusal ? error.code : CODES.failed;
      reply({ jsonrpc: '2.0', id: id ?? null, error: { code, message: error instanceof Error ? error.message : String(error) } });
      if (code === CODES.refused) socket.end();
    }
  }

  private async answer(client: Client, method: string, params: unknown): Promise<unknown> {
    if (method === HELLO) {
      const token = isRecord(params) ? params.token : undefined;
      if (typeof token !== 'string' || !this.endpoint || !sameText(token, this.endpoint.token)) throw new Refusal(CODES.refused, 'Wrong token.');
      client.greeted = true;
      return { name: 'XLauncher', version: this.options.version, protocol: PROTOCOL, window: this.options.window } satisfies Hello;
    }
    if (!client.greeted) throw new Refusal(CODES.refused, 'Say hello first.');
    if (params !== undefined && !Array.isArray(params)) throw new Refusal(CODES.badParams, 'The arguments have to be a list.');
    const args: unknown[] = params ?? [];
    if (method === WATCH) {
      const unknown = args.find((name) => typeof name !== 'string' || !this.options.events.includes(name));
      if (unknown !== undefined) throw new Refusal(CODES.badParams, `There is no event called ${String(unknown)}.`);
      client.watching = args.length ? new Set(args as string[]) : 'all';
      return [...(client.watching === 'all' ? this.options.events : client.watching)];
    }
    if (method === LEAVE && this.options.leave) {
      const busy = await this.options.leave();
      return { left: !busy.length, busy } satisfies Leave;
    }
    if (!this.options.methods.includes(method)) throw new Refusal(CODES.unknownMethod, `There is no method called ${method}.`);
    return this.options.call(method, args);
  }
}
