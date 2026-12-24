import { API_METHODS, EVENTS, type Api } from '@shared/types';
import { Control, Taken } from '../main/control';
import { setUserAgent } from '../main/core/modrinth';
import { Service } from '../main/service';
import { outside } from './outside';

export interface ServeOptions {
  /** The launcher's data folder, the same one the desktop app uses. */
  dir: string;
  version: string;
  /** The Azure client ID that Microsoft sign-in uses. */
  clientId: string;
  /** Stops by itself once nothing has gone on for this long, in milliseconds. Without it, it runs until it is stopped. */
  idle?: number;
  /** A line about what it is doing, for whoever started it. */
  say(text: string): void;
  /** Stops it. */
  signal?: AbortSignal;
}

/**
 * Runs the launcher without a window: the same service on the same data as the desktop app, reached
 * through the same socket. It makes way when the app opens. Resolves when it has stopped.
 */
export async function serve({ dir, version, clientId, idle, say, signal }: ServeOptions): Promise<void> {
  let service: Service | undefined;
  let calls = 0;
  let stopping = false;
  let clock: NodeJS.Timeout | undefined;
  let nowReady = () => {};
  const ready = new Promise<void>((done) => (nowReady = done));
  let finish = () => {};
  const finished = new Promise<void>((done) => (finish = done));

  /** What stopping now would cut off. A program that only listens for events isn't part of it. */
  const busy = () => [...(service?.activity() ?? []), ...(calls ? ['A command is still being carried out.'] : [])];

  const stop = async (why: string) => {
    if (stopping) return;
    stopping = true;
    clearInterval(clock);
    say(why);
    // What it knows is written down before the socket closes, because that is when the next launcher starts reading.
    await service?.dispose().catch(() => {});
    await control.stop();
    finish();
  };

  const control = new Control({
    dir,
    version,
    window: false,
    methods: API_METHODS,
    events: EVENTS,
    call: async (method, args) => {
      calls++;
      try {
        // The socket is open before the files are read, so that no other launcher starts on them in between.
        await ready;
        return await (service!.program[method as keyof Api] as (...a: unknown[]) => Promise<unknown>)(...args);
      } finally {
        calls--;
      }
    },
    leave: async () => {
      const keeps = stopping ? [] : busy();
      if (!keeps.length) setImmediate(() => void stop('The XLauncher window is opening, so this makes way for it.'));
      return keeps;
    },
  });

  try {
    await control.start();
  } catch (error) {
    if (!(error instanceof Taken)) throw error;
    return say('XLauncher is already running on this data, so there is nothing to start.');
  }
  try {
    setUserAgent(`XLauncher/${version}`);
    service = new Service(outside({ dir, version, clientId, emit: (name, payload) => control.emit(name, payload) }));
    await service.start();
  } catch (error) {
    await control.stop();
    throw error;
  }
  nowReady();
  say(`XLauncher ${version} is running without a window, on the data in ${dir}.`);

  if (signal?.aborted) void stop('Stopped.');
  signal?.addEventListener('abort', () => void stop('Stopped.'), { once: true });
  if (idle !== undefined) {
    let quietSince = Date.now();
    clock = setInterval(() => {
      if (control.connected || busy().length) quietSince = Date.now();
      else if (Date.now() - quietSince >= idle) void stop('Nothing is going on any more, so this stops.');
    }, Math.min(1000, Math.max(20, idle / 4)));
  }
  await finished;
}
