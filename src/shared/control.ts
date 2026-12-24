/**
 * How other programs on this computer drive the running launcher. xlmc speaks it, and anything else can.
 *
 * The launcher listens on a local socket: a Unix socket, or a named pipe on Windows. Where it is, and
 * the token a program has to show, are in the endpoint file in the launcher's data folder. Messages
 * are JSON-RPC 2.0, one to a line. A program says hello first:
 *
 *   → {"jsonrpc":"2.0","id":1,"method":"hello","params":{"token":"…"}}
 *   ← {"jsonrpc":"2.0","id":1,"result":{"name":"XLauncher","version":"0.1.0","protocol":1,"window":true}}
 *
 * After that it can call every method of Api in types.ts by name, with the arguments as a list:
 *
 *   → {"jsonrpc":"2.0","id":2,"method":"instanceSize","params":["petal-creek-1a2b3c"]}
 *   ← {"jsonrpc":"2.0","id":2,"result":1048576}
 *
 * "watch" takes the names of the events in Events to be told about, or nothing for all of them. They
 * then arrive as they happen, for as long as the connection stays open:
 *
 *   → {"jsonrpc":"2.0","id":3,"method":"watch","params":["session","job"]}
 *   ← {"jsonrpc":"2.0","method":"event","params":{"name":"session","payload":{…}}}
 *
 * Nobody is asked anything on a program's behalf. Where the window would get a file dialog, a program
 * gives the full path. What the window would have to confirm, such as deleting an instance, just happens.
 *
 * One launcher at a time works on a data folder, and the endpoint file is how the next one finds it.
 * It is the desktop app, or the same launcher without a window, which xlmc starts when the app isn't
 * open. The app takes over from that one by asking it to leave:
 *
 *   → {"jsonrpc":"2.0","id":4,"method":"leave"}
 *   ← {"jsonrpc":"2.0","id":4,"result":{"left":true,"busy":[]}}
 *
 * It stops then, unless something is going on that this would cut off. A launcher with a window
 * doesn't know the method.
 */

/**
 * Raise it when an older program would misunderstand the launcher or the other way round: a message
 * that moved, or a field that changed its meaning. New methods and extra fields are fine without it.
 */
export const PROTOCOL = 1;

/** In the launcher's data folder, for as long as the launcher runs. Only the person it belongs to can read it. */
export const ENDPOINT_FILE = 'control.json';

export interface Endpoint {
  protocol: number;
  /** The path of the Unix socket, or the name of the pipe on Windows. */
  socket: string;
  token: string;
  /** The launcher's process. */
  pid: number;
  /** The launcher's version. */
  version: string;
  /** Whether it is the desktop app. If not, it is the launcher that xlmc runs without a window. */
  window: boolean;
}

/** What "hello" answers with. */
export interface Hello {
  name: string;
  version: string;
  protocol: number;
  /** As in Endpoint. A launcher from before there was one without a window doesn't say. */
  window?: boolean;
}

/** What "leave" answers with. */
export interface Leave {
  /** Whether the launcher is stopping. Its endpoint file is gone when it has. */
  left: boolean;
  /** What is going on that kept it from stopping, a line for each, in words meant for a person. */
  busy: string[];
}

/** The methods that aren't part of Api. */
export const HELLO = 'hello';
export const WATCH = 'watch';
export const LEAVE = 'leave';
/** The method of the messages that carry an event. */
export const EVENT = 'event';

export const CODES = {
  /** The line wasn't JSON. */
  parse: -32700,
  /** It was, but not a request. */
  invalid: -32600,
  unknownMethod: -32601,
  badParams: -32602,
  /** The launcher tried and couldn't. The message says why, in words meant for a person. */
  failed: -32000,
  /** No hello yet, or one with the wrong token. */
  refused: -32001,
} as const;

export interface Request {
  jsonrpc: '2.0';
  /** Left out when no answer is wanted. */
  id?: number | string | null;
  method: string;
  params?: unknown;
}

export type Response =
  | { jsonrpc: '2.0'; id: number | string | null; result: unknown }
  | { jsonrpc: '2.0'; id: number | string | null; error: { code: number; message: string } };

export interface EventMessage {
  jsonrpc: '2.0';
  method: typeof EVENT;
  params: { name: string; payload: unknown };
}
