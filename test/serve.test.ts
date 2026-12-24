import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client, NotRunning } from '../src/cli/client';
import { serve } from '../src/cli/serve';
import { askToLeave, Control, gone } from '../src/main/control';
import { exists } from '../src/main/core/files';
import { ENDPOINT_FILE, type Endpoint } from '../src/shared/control';

const setup = { name: 'Petal Creek', scene: 'cherry', mc: '1.21.4', loader: 'vanilla', ram: 4 } as const;

let dir: string;
let said: string[];
let stop: AbortController;
let running: Promise<void> | undefined;

/** Runs the launcher without a window, as "xlmc serve" does, and resolves once it answers. */
async function start(idle?: number): Promise<Client> {
  running = serve({ dir, version: '1.2.3', clientId: '', idle, say: (text) => said.push(text), signal: stop.signal });
  for (;;) {
    try {
      return await Client.connect(dir);
    } catch (error) {
      if (!(error instanceof NotRunning)) throw error;
      await new Promise((go) => setTimeout(go, 10));
    }
  }
}
const endpoint = async () => JSON.parse(await readFile(join(dir, ENDPOINT_FILE), 'utf8')) as Endpoint;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'xl-serve-'));
  said = [];
  stop = new AbortController();
  running = undefined;
});
afterEach(async () => {
  stop.abort();
  await running;
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

describe('the launcher without a window', () => {
  it('is the same launcher on the same folder, and says that it has no window', async () => {
    const client = await start();
    expect(client.hello).toEqual({ name: 'XLauncher', version: '1.2.3', protocol: 1, window: false });
    expect((await endpoint()).window).toBe(false);
    const made = await client.api.createInstance(setup);
    const snapshot = await client.api.snapshot();
    expect(snapshot.instances.map((i) => i.id)).toEqual([made.id]);
    expect(snapshot.gameDir).toBe(join(dir, 'game'));
    expect(snapshot.about).toContainEqual(['Build', 'xlmc, without a window']);
    expect(snapshot.settings.theme).toBe('dark');
    expect(said).toEqual([`XLauncher 1.2.3 is running without a window, on the data in ${dir}.`]);
    client.close();
  });

  it('leaves what it did where the next launcher finds it', async () => {
    const first = await start();
    const made = await first.api.createInstance(setup);
    await first.api.updateInstance(made.id, { ram: 6 });
    await first.api.setSettings({ compact: true });
    first.close();
    stop.abort();
    await running;
    expect(await exists(join(dir, ENDPOINT_FILE))).toBe(false);
    expect(await exists(join(dir, 'game', 'instances', made.id, 'instance.json'))).toBe(true);
    expect(JSON.parse(await readFile(join(dir, 'config.json'), 'utf8'))).toMatchObject({ settings: { compact: true }, gameDir: join(dir, 'game') });

    stop = new AbortController();
    const second = await start();
    const snapshot = await second.api.snapshot();
    expect(snapshot.instances).toMatchObject([{ id: made.id, name: 'Petal Creek', ram: 6 }]);
    expect(snapshot.settings.compact).toBe(true);
    second.close();
  });

  it('never asks anybody, and takes full paths', async () => {
    const client = await start();
    const { id } = await client.api.createInstance(setup);
    await expect(client.api.importPack()).rejects.toThrow('That needs a path.');
    await expect(client.api.exportPack(id, 'petal.mrpack')).rejects.toThrow("isn't a full path.");
    expect(await client.api.exportPack(id, join(dir, 'petal.mrpack'))).toBe(join(dir, 'petal.mrpack'));
    expect(await client.api.deleteInstance(id)).toBe(true);
    client.close();
  });

  it('tells a program that watches what happens', async () => {
    const client = await start();
    const seen: string[] = [];
    await client.watch(['instances'], (event) => void seen.push(event.name));
    await client.api.createInstance(setup);
    await vi.waitFor(() => expect(seen).toContain('instances'));
    client.close();
  });
});

describe('stopping by itself', () => {
  it('waits for the last program to go, and then for nothing to have gone on for a while', async () => {
    const client = await start(150);
    await new Promise((go) => setTimeout(go, 500));
    expect(await client.api.snapshot()).toMatchObject({ instances: [] });
    client.close();
    await running;
    expect(said.at(-1)).toBe('Nothing is going on any more, so this stops.');
    expect(await exists(join(dir, ENDPOINT_FILE))).toBe(false);
  });

  it('stays for as long as a game is starting or running, with nobody connected', async () => {
    // Mojang never answers here, so the launch stays where it is until that changes.
    let offline = false;
    const asked: ((error: Error) => void)[] = [];
    const down = () => new TypeError('fetch failed');
    vi.stubGlobal('fetch', vi.fn(() => (offline ? Promise.reject(down()) : new Promise((_, fail) => asked.push(fail)))));
    const client = await start(150);
    const { id } = await client.api.createInstance(setup);
    void client.api.launch(id).catch(() => {});
    await vi.waitFor(async () => expect((await client.api.snapshot()).sessions).toMatchObject([{ phase: 'launching' }]));
    client.close();
    await new Promise((go) => setTimeout(go, 600));
    const still = await Client.connect(dir);
    expect((await still.api.snapshot()).sessions).toMatchObject([{ instanceId: id, phase: 'launching' }]);
    still.close();
    offline = true;
    for (const fail of asked) fail(down());
    await running;
    expect(said.at(-1)).toBe('Nothing is going on any more, so this stops.');
  }, 30_000);

  it('runs until it is stopped when no time was given', async () => {
    const client = await start();
    client.close();
    await new Promise((go) => setTimeout(go, 400));
    (await Client.connect(dir)).close();
    stop.abort();
    await running;
    expect(said.at(-1)).toBe('Stopped.');
  });
});

describe('when the desktop app opens', () => {
  it('makes way at once when nothing is going on, also with a program that only listens', async () => {
    const client = await start();
    await client.watch([], () => {});
    const at = await endpoint();
    expect(await askToLeave(at)).toEqual({ left: true, busy: [] });
    expect(await gone(at)).toBe(true);
    await running;
    await client.closed;
    expect(said.at(-1)).toBe('The XLauncher window is opening, so this makes way for it.');
    expect(await exists(join(dir, ENDPOINT_FILE))).toBe(false);

    // The app can start on the folder now.
    const app = new Control({ dir, version: '1.2.3', window: true, methods: [], events: [], call: async () => undefined });
    expect((await app.start()).window).toBe(true);
    await app.stop();
  });

  it('stays until what it is doing is done, and says what that is', async () => {
    let offline = false;
    const asked: ((error: Error) => void)[] = [];
    const down = () => new TypeError('fetch failed');
    vi.stubGlobal('fetch', vi.fn(() => (offline ? Promise.reject(down()) : new Promise((_, fail) => asked.push(fail)))));
    const client = await start();
    const { id } = await client.api.createInstance(setup);
    const launch = client.api.launch(id).catch(() => {});
    await vi.waitFor(async () => expect((await client.api.snapshot()).sessions).toMatchObject([{ phase: 'launching' }]));
    const at = await endpoint();
    expect(await askToLeave(at)).toEqual({ left: false, busy: ['Petal Creek is starting.', 'A command is still being carried out.'] });
    expect(await client.api.snapshot()).toMatchObject({ instances: [{ id }] });

    offline = true;
    for (const fail of asked) fail(down());
    await launch;
    await vi.waitFor(async () => expect(await askToLeave(at)).toEqual({ left: true, busy: [] }), { timeout: 15_000 });
    await running;
  }, 30_000);

  it('starts nothing where the app, or another launcher, is working already', async () => {
    const app = new Control({ dir, version: '1.2.3', window: true, methods: ['echo'], events: [], call: async (_method, args) => args });
    const at = await app.start();
    await serve({ dir, version: '1.2.3', clientId: '', say: (text) => said.push(text) });
    expect(said).toEqual(['XLauncher is already running on this data, so there is nothing to start.']);
    expect(await endpoint()).toEqual(at);
    const client = await Client.connect(dir);
    expect(await client.request('echo', [1])).toEqual([1]);
    client.close();
    await app.stop();
  });
});
