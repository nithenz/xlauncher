import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CallError, Client, NotRunning } from '../src/cli/client';
import { exists } from '../src/main/core/files';
import { askToLeave, Control, gone, Taken, type ControlOptions } from '../src/main/control';
import { CODES, ENDPOINT_FILE, type Endpoint } from '../src/shared/control';

const windows = process.platform === 'win32';
let dir: string;
let control: Control;
let calls: [method: string, args: unknown[]][];

const launcher = (folder: string, more: Partial<ControlOptions> = {}) =>
  new Control({
    dir: folder,
    version: '1.2.3',
    window: true,
    ...more,
    methods: ['echo', 'nothing', 'fail'],
    events: ['job', 'log'],
    call: async (method, args) => {
      calls.push([method, args]);
      if (method === 'fail') throw new Error('Close the game first.');
      return method === 'echo' ? args : undefined;
    },
  });

/** Sends lines as they are and resolves to the lines that came back by the time the launcher hung up or went quiet. */
function talk(socket: string, lines: string[]): Promise<{ id?: unknown; result?: unknown; error?: { code: number; message: string } }[]> {
  return new Promise((done, fail) => {
    const connection = connect(socket);
    let text = '';
    let quiet: NodeJS.Timeout;
    const finish = () => done(text.split('\n').filter(Boolean).map((line) => JSON.parse(line)));
    connection.setEncoding('utf8');
    connection.on('connect', () => connection.write(lines.map((line) => `${line}\n`).join('')));
    connection.on('data', (chunk: string) => {
      text += chunk;
      clearTimeout(quiet);
      quiet = setTimeout(() => connection.destroy(), 100);
    });
    connection.on('close', finish);
    connection.on('error', fail);
  });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'xl-control-'));
  calls = [];
  control = launcher(dir);
});
afterEach(async () => {
  await control.stop();
  await rm(dir, { recursive: true, force: true });
});

describe('the endpoint file', () => {
  it('says where the socket is, and only its owner can read it', async () => {
    const endpoint = await control.start();
    expect(JSON.parse(await readFile(join(dir, ENDPOINT_FILE), 'utf8'))).toEqual(endpoint);
    expect(endpoint).toMatchObject({ protocol: 1, version: '1.2.3', pid: process.pid, window: true });
    expect(endpoint.token).toMatch(/^[0-9a-f]{64}$/);
    if (windows) return;
    expect(endpoint.socket).toBe(join(dir, 'control.sock'));
    expect((await stat(join(dir, ENDPOINT_FILE))).mode & 0o777).toBe(0o600);
    expect((await stat(endpoint.socket)).mode & 0o777).toBe(0o600);
  });

  it('is gone with the socket once the launcher stops', async () => {
    const { socket } = await control.start();
    await control.stop();
    expect(await exists(join(dir, ENDPOINT_FILE))).toBe(false);
    if (!windows) expect(await exists(socket)).toBe(false);
    await expect(Client.connect(dir)).rejects.toBeInstanceOf(NotRunning);
  });

  it('gets a new token every time', async () => {
    const first = (await control.start()).token;
    await control.stop();
    expect((await control.start()).token).not.toBe(first);
  });

  it.skipIf(windows)('puts the socket elsewhere when the path in the data folder is too long for one', async () => {
    const deep = join(dir, 'a'.repeat(60), 'b'.repeat(60));
    const far = launcher(deep);
    try {
      const { socket } = await far.start();
      expect(dirname(socket)).not.toBe(deep);
      expect(Buffer.byteLength(socket)).toBeLessThanOrEqual(100);
      const client = await Client.connect(deep);
      expect(await client.request('echo', [1])).toEqual([1]);
      client.close();
    } finally {
      await far.stop();
    }
  });

  it.skipIf(windows)('starts over a socket that a killed launcher left behind', async () => {
    await writeFile(join(dir, 'control.sock'), '');
    await control.start();
    const client = await Client.connect(dir);
    expect(client.hello).toEqual({ name: 'XLauncher', version: '1.2.3', protocol: 1, window: true });
    client.close();
  });
});

describe('one launcher at a time', () => {
  it('turns the second away and leaves the first as it is', async () => {
    const endpoint = await control.start();
    const second = launcher(dir, { window: false });
    await expect(second.start()).rejects.toBeInstanceOf(Taken);
    await expect(second.start()).rejects.toMatchObject({ endpoint });
    await second.stop();
    expect(JSON.parse(await readFile(join(dir, ENDPOINT_FILE), 'utf8'))).toEqual(endpoint);
    const client = await Client.connect(dir);
    expect(await client.request('echo', ['still here'])).toEqual(['still here']);
    client.close();
  });

  it('lets one through when many start at the same moment', async () => {
    const many = Array.from({ length: 6 }, () => launcher(dir));
    const started = await Promise.allSettled(many.map((one) => one.start()));
    expect(started.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    for (const s of started) if (s.status === 'rejected') expect(s.reason).toBeInstanceOf(Taken);
    const client = await Client.connect(dir);
    expect(await client.request('echo', [1])).toEqual([1]);
    client.close();
    await Promise.all(many.map((one) => one.stop()));
    expect(await exists(join(dir, ENDPOINT_FILE))).toBe(false);
  });

  it('starts where a launcher was killed and left its file', async () => {
    const dead = { protocol: 1, socket: windows ? '\\\\.\\pipe\\xlauncher-gone' : join(dir, 'control.sock'), token: 'f'.repeat(64), pid: 1, version: '0.9.0', window: true } satisfies Endpoint;
    await writeFile(join(dir, ENDPOINT_FILE), JSON.stringify(dead));
    const endpoint = await control.start();
    expect(endpoint.token).not.toBe(dead.token);
    expect(JSON.parse(await readFile(join(dir, ENDPOINT_FILE), 'utf8'))).toEqual(endpoint);
  });

  it('does not clear away what the next launcher has put there', async () => {
    const endpoint = await control.start();
    const next = { ...endpoint, token: 'e'.repeat(64), pid: 2 };
    await writeFile(join(dir, ENDPOINT_FILE), JSON.stringify(next));
    await control.stop();
    expect(JSON.parse(await readFile(join(dir, ENDPOINT_FILE), 'utf8'))).toEqual(next);
  });

  it('starts although a lock was left by one that was killed halfway', async () => {
    const { mkdir, utimes } = await import('node:fs/promises');
    await mkdir(join(dir, 'control.lock'));
    const old = new Date(Date.now() - 60_000);
    await utimes(join(dir, 'control.lock'), old, old);
    await control.start();
    expect(await exists(join(dir, 'control.lock'))).toBe(false);
  });
});

describe('making way for the window', () => {
  let keeps: string[];
  let background: Control;
  let stopped: Promise<void> | undefined;
  beforeEach(() => {
    keeps = [];
    stopped = undefined;
    background = launcher(dir, {
      window: false,
      leave: async () => {
        // As the launcher does it: it stops right after it has said that it will.
        if (!keeps.length) setImmediate(() => (stopped = background.stop()));
        return keeps;
      },
    });
  });
  afterEach(async () => {
    await stopped;
    await background.stop();
  });

  it('says that it has no window, in the file and when greeted', async () => {
    expect((await background.start()).window).toBe(false);
    const client = await Client.connect(dir);
    expect(client.hello.window).toBe(false);
    client.close();
  });

  it('stays while something is going on, and says what', async () => {
    const endpoint = await background.start();
    keeps = ['Petal Creek is running.'];
    expect(await askToLeave(endpoint)).toEqual({ left: false, busy: ['Petal Creek is running.'] });
    expect(await gone(endpoint, 100)).toBe(false);
    const client = await Client.connect(dir);
    expect(await client.request('echo', [1])).toEqual([1]);
    client.close();
  });

  it('leaves when nothing is, so the next one can start on the same folder', async () => {
    const endpoint = await background.start();
    expect(await askToLeave(endpoint)).toEqual({ left: true, busy: [] });
    expect(await gone(endpoint)).toBe(true);
    await stopped;
    expect(await exists(join(dir, ENDPOINT_FILE))).toBe(false);
    expect((await control.start()).window).toBe(true);
  });

  it('counts as gone when it can no longer be reached', async () => {
    const endpoint = await background.start();
    await background.stop();
    expect(await askToLeave(endpoint)).toEqual({ left: true, busy: [] });
    expect(await gone(endpoint)).toBe(true);
  });

  it('is not something a launcher with a window does', async () => {
    const endpoint = await control.start();
    expect(await askToLeave(endpoint)).toEqual({ left: false, busy: ['There is no method called leave.'] });
    expect(calls).toEqual([]);
  });

  it('is not done for a program that does not know the token', async () => {
    const endpoint = await background.start();
    expect((await askToLeave({ ...endpoint, token: 'f'.repeat(64) })).left).toBe(false);
    expect(await gone(endpoint, 100)).toBe(false);
  });
});

describe('saying hello', () => {
  it('refuses a call that comes before it, and hangs up', async () => {
    const { socket } = await control.start();
    const replies = await talk(socket, ['{"jsonrpc":"2.0","id":1,"method":"echo","params":[1]}', '{"jsonrpc":"2.0","id":2,"method":"echo","params":[2]}']);
    expect(replies[0]).toMatchObject({ id: 1, error: { code: CODES.refused } });
    expect(calls).toEqual([]);
  });

  it('refuses the wrong token, and hangs up', async () => {
    const { socket, token } = await control.start();
    const lastChanged = `${token.slice(0, -1)}${token.endsWith('0') ? '1' : '0'}`;
    for (const wrong of [lastChanged, '', token.slice(1), 7, undefined]) {
      const replies = await talk(socket, [
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'hello', params: { token: wrong } }),
        '{"jsonrpc":"2.0","id":2,"method":"echo","params":[2]}',
      ]);
      expect(replies[0]).toMatchObject({ id: 1, error: { code: CODES.refused } });
    }
    expect(calls).toEqual([]);
  });

  it('tells a program that the launcher is not running when the file is left from another one', async () => {
    const { socket } = await control.start();
    await writeFile(join(dir, ENDPOINT_FILE), JSON.stringify({ protocol: 1, socket, token: 'f'.repeat(64), pid: 1, version: '1.2.3', window: true } satisfies Endpoint));
    await expect(Client.connect(dir)).rejects.toBeInstanceOf(NotRunning);
  });

  it('turns away a program that speaks another version of this', async () => {
    const endpoint = await control.start();
    await writeFile(join(dir, ENDPOINT_FILE), JSON.stringify({ ...endpoint, protocol: 2 }));
    await expect(Client.connect(dir)).rejects.toThrow("don't understand each other");
  });
});

describe('calling the launcher', () => {
  let client: Client;
  beforeEach(async () => {
    await control.start();
    client = await Client.connect(dir);
  });
  afterEach(() => client.close());

  it('passes the arguments on and the answer back', async () => {
    expect(await client.request('echo', ['petal-creek', { worlds: true }, null])).toEqual(['petal-creek', { worlds: true }, null]);
    expect(calls).toEqual([['echo', ['petal-creek', { worlds: true }, null]]]);
  });

  it('takes a call without arguments', async () => {
    expect(await client.request('echo')).toEqual([]);
  });

  it('answers null when there is nothing to say', async () => {
    expect(await client.request('nothing', [])).toBeNull();
  });

  it('leaves out what was left out at the end, where JSON would say null', async () => {
    const api = client.api as unknown as { echo(...args: unknown[]): Promise<unknown> };
    expect(await api.echo('a', undefined, undefined)).toEqual(['a']);
  });

  it('gives the reason when the launcher could not do it', async () => {
    const failed = await client.request('fail', []).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(CallError);
    expect(failed).toMatchObject({ message: 'Close the game first.', code: CODES.failed });
  });

  it('only calls the methods it was given', async () => {
    await expect(client.request('constructor', [])).rejects.toMatchObject({ code: CODES.unknownMethod });
    await expect(client.request('toString', [])).rejects.toMatchObject({ code: CODES.unknownMethod });
    expect(calls).toEqual([]);
  });

  it('wants the arguments as a list', async () => {
    await expect(client.request('echo', { id: 'x' })).rejects.toMatchObject({ code: CODES.badParams });
    expect(calls).toEqual([]);
  });

  it('answers many calls at once, each with its own', async () => {
    const answers = await Promise.all(Array.from({ length: 50 }, (_, n) => client.request('echo', [n])));
    expect(answers).toEqual(Array.from({ length: 50 }, (_, n) => [n]));
  });

  it('fails the calls that were waiting when the launcher goes away', async () => {
    const slow = launcher(await mkdtemp(join(tmpdir(), 'xl-control-')));
    const { socket, token } = await slow.start();
    const hung = talk(socket, [JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'hello', params: { token } })]);
    await control.stop();
    await expect(client.request('echo', [])).rejects.toThrow('closed the connection');
    await hung;
    await slow.stop();
  });
});

describe('what is not a request', () => {
  it('is answered without hanging up', async () => {
    const { socket, token } = await control.start();
    const replies = await talk(socket, [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'hello', params: { token } }),
      'not json',
      '[1,2]',
      '{"jsonrpc":"2.0","id":{},"method":"echo"}',
      '{"jsonrpc":"2.0","id":5,"method":"echo","params":["still here"]}',
    ]);
    // What can be answered at once is, so the answers don't have to come in the order of the questions.
    expect(replies.filter((r) => r.id === null).map((r) => r.error?.code)).toEqual([CODES.parse, CODES.invalid, CODES.invalid]);
    expect(replies.find((r) => r.id === 5)).toMatchObject({ result: ['still here'] });
  });

  it('gets no answer when it has no id, but is still done', async () => {
    const { socket, token } = await control.start();
    const replies = await talk(socket, [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'hello', params: { token } }),
      '{"jsonrpc":"2.0","method":"echo","params":["quietly"]}',
      '{"jsonrpc":"2.0","id":2,"method":"nothing"}',
    ]);
    expect(replies.map((r) => r.id)).toEqual([1, 2]);
    expect(calls.map(([method]) => method)).toEqual(['echo', 'nothing']);
  });

  it('hangs up on a line that is too long to be a request', async () => {
    const { socket } = await control.start();
    expect(await talk(socket, ['x'.repeat(1024 ** 2 + 1)])).toEqual([]);
    expect(await talk(socket, [`${'x'.repeat(1024 ** 2)}\n${'y'.repeat(1024 ** 2 + 1)}`])).toMatchObject([{ error: { code: CODES.parse } }]);
  });
});

describe('watching', () => {
  it('sends a program the events it asked for, and no others', async () => {
    await control.start();
    const [jobs, all, none] = await Promise.all([Client.connect(dir), Client.connect(dir), Client.connect(dir)]);
    const seen: Record<string, unknown[]> = { jobs: [], all: [] };
    await jobs.watch(['job'], (event) => seen.jobs!.push(event));
    await all.watch([], (event) => seen.all!.push(event));
    control.emit('job', { id: 'a', pct: 40 });
    control.emit('log', { lines: [] });
    // An answer comes after the events that were sent before it.
    await Promise.all([jobs.request('nothing'), all.request('nothing'), none.request('nothing')]);
    expect(seen.jobs).toEqual([{ name: 'job', payload: { id: 'a', pct: 40 } }]);
    expect(seen.all).toEqual([{ name: 'job', payload: { id: 'a', pct: 40 } }, { name: 'log', payload: { lines: [] } }]);
    for (const client of [jobs, all, none]) client.close();
  });

  it('says which events there are to a program that asks for another', async () => {
    await control.start();
    const client = await Client.connect(dir);
    await expect(client.request('watch', ['jobs'])).rejects.toMatchObject({ code: CODES.badParams, message: 'There is no event called jobs.' });
    expect(await client.request('watch', [])).toEqual(['job', 'log']);
    client.close();
  });

  it('carries on when a program that watched has gone', async () => {
    await control.start();
    const client = await Client.connect(dir);
    await client.watch(['job'], () => {});
    client.close();
    await client.closed;
    expect(() => control.emit('job', {})).not.toThrow();
  });
});
