import { readFile } from 'node:fs/promises';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import { ENDPOINT_FILE, EVENT, HELLO, PROTOCOL, WATCH, type Endpoint, type Hello, type Request } from '@shared/control';
import type { Api, Events } from '@shared/types';

/** There is no launcher to talk to. */
export class NotRunning extends Error {
  constructor(readonly dir: string) {
    super("XLauncher isn't running.");
  }
}

/** The launcher answered with an error. The codes are in shared/control.ts. */
export class CallError extends Error {
  constructor(message: string, readonly code: number) {
    super(message);
  }
}

/** One event, with the name that says what its payload is. */
export type Happening = { [K in keyof Events]: { name: K; payload: Events[K] } }[keyof Events];
type Listener = (event: Happening) => void;

/** A connection to the running launcher: the desktop app, or the launcher that xlmc runs without a window. */
export class Client {
  /** Every method of the launcher, called as if it were here. */
  readonly api = new Proxy({}, {
    get: (_target, method: string) => (...args: unknown[]) => {
      // In JSON a missing argument at the end would turn into null, which is not the same as leaving it out.
      while (args.length && args.at(-1) === undefined) args.pop();
      return this.request(method, args);
    },
  }) as Api;

  /** Settles when the connection is gone, whoever closed it. */
  readonly closed: Promise<void>;
  /** What the launcher said about itself. */
  hello: Hello = { name: '', version: '', protocol: 0 };
  /** The data folder of the launcher this talks to. */
  dir = '';

  private last = 0;
  private waiting = '';
  private readonly pending = new Map<number, { done(value: unknown): void; fail(error: Error): void }>();
  private readonly listeners = new Set<Listener>();

  private constructor(private readonly socket: Socket) {
    this.closed = new Promise((done) => socket.once('close', () => done()));
    socket.on('data', (chunk: string) => this.read(chunk));
    socket.on('error', () => {});
    socket.once('close', () => {
      for (const { fail } of this.pending.values()) fail(new Error('XLauncher closed the connection.'));
      this.pending.clear();
    });
  }

  /** Finds the launcher that keeps its data in a folder, and says hello to it. */
  static async connect(dir: string): Promise<Client> {
    let endpoint: Endpoint;
    try {
      endpoint = JSON.parse(await readFile(join(dir, ENDPOINT_FILE), 'utf8')) as Endpoint;
    } catch {
      throw new NotRunning(dir);
    }
    if (endpoint.protocol !== PROTOCOL) {
      throw new Error(`XLauncher ${endpoint.version} and this xlmc don't understand each other. Use the xlmc that came with it.`);
    }
    const socket = await new Promise<Socket>((done, fail) => {
      const opening = connect(endpoint.socket);
      opening.once('connect', () => done(opening.off('error', fail)));
      opening.once('error', fail);
      // The file stays behind when the launcher is killed, and then nothing is listening.
    }).catch(() => Promise.reject(new NotRunning(dir)));
    socket.setEncoding('utf8');
    const client = new Client(socket);
    client.dir = dir;
    try {
      client.hello = (await client.request(HELLO, { token: endpoint.token })) as Hello;
    } catch {
      // It hung up, or the file was of a launcher that has just made way for the next. Either way this one is gone.
      client.close();
      throw new NotRunning(dir);
    }
    return client;
  }

  private read(chunk: string): void {
    this.waiting += chunk;
    let end: number;
    while ((end = this.waiting.indexOf('\n')) >= 0) {
      const line = this.waiting.slice(0, end);
      this.waiting = this.waiting.slice(end + 1);
      if (!line.trim()) continue;
      let message: { id?: unknown; method?: unknown; params?: Happening; result?: unknown; error?: { code: number; message: string } };
      try {
        message = JSON.parse(line) as typeof message;
      } catch {
        continue;
      }
      if (message.method === EVENT && message.params) {
        for (const listener of this.listeners) listener(message.params);
        continue;
      }
      const asked = typeof message.id === 'number' ? this.pending.get(message.id) : undefined;
      if (!asked) continue;
      this.pending.delete(message.id as number);
      if (message.error) asked.fail(new CallError(message.error.message, message.error.code));
      else asked.done(message.result);
    }
  }

  request(method: string, params?: unknown): Promise<unknown> {
    return new Promise((done, fail) => {
      if (this.socket.destroyed) return fail(new Error('XLauncher closed the connection.'));
      const id = ++this.last;
      this.pending.set(id, { done, fail });
      this.socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params } satisfies Request)}\n`);
    });
  }

  /**
   * Calls the listener for every event with one of these names, from now until the connection closes.
   * Without names it is every event. Asking again replaces what was asked for before.
   */
  async watch(names: (keyof Events)[], listener: Listener): Promise<void> {
    this.listeners.add(listener);
    await this.request(WATCH, names);
  }

  close(): void {
    this.socket.destroy();
  }
}
