import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Accounts, type Vault } from '../src/main/core/auth';

const vault: Vault = {
  available: () => true,
  lock: (text) => Buffer.from(text).toString('hex'),
  unlock: (text) => Buffer.from(text, 'hex').toString(),
};
type Reply = [number, unknown];
let replies: Record<string, Reply[]>;
let asked: { url: string; body: string }[];
let file = '';

const good = (): Record<string, Reply[]> => ({
  devicecode: [[200, { device_code: 'd', user_code: 'F7K2-9QXD', verification_uri: 'https://www.microsoft.com/link', expires_in: 900, interval: 0.01 }]],
  token: [[400, { error: 'authorization_pending' }], [200, { access_token: 'ms', refresh_token: 'refresh-1' }]],
  authenticate: [[200, { Token: 'xbl', DisplayClaims: { xui: [{ uhs: 'hash' }] } }]],
  authorize: [[200, { Token: 'xsts', DisplayClaims: { xui: [{ uhs: 'hash', xid: '42' }] } }]],
  login_with_xbox: [[200, { access_token: 'mc-secret', expires_in: 86400 }]],
  profile: [[200, { id: 'uuid', name: 'mossbyte', skins: [{ url: 'http://textures.minecraft.net/x', state: 'ACTIVE' }] }]],
});

beforeEach(async () => {
  file = join(await mkdtemp(join(tmpdir(), 'xl-')), 'accounts.json');
  replies = good();
  asked = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    asked.push({ url, body: String(init?.body ?? '') });
    const list = replies[new URL(url).pathname.split('/').at(-1)!]!;
    const [status, body] = list.length > 1 ? list.shift()! : list[0]!;
    return Response.json(body, { status });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const make = (clientId = 'client') => new Accounts(file, clientId, vault, async () => 'data:face', () => {});
/** The launcher that xlmc runs without a window: no keychain, and nothing to draw a face with. */
const noVault: Vault = {
  available: () => false,
  lock: () => {
    throw new Error('no keychain');
  },
  unlock: () => {
    throw new Error('no keychain');
  },
};
const windowless = () => new Accounts(file, 'client', noVault, async () => undefined, () => {}, true);
const signIn = (accounts: Accounts) =>
  new Promise<{ name: string } | { error: string }>((done, fail) => void accounts.start(done).then((c) => expect(c.code).toBe('F7K2-9QXD'), fail));

describe('sign-in', () => {
  it('goes from code to player and keeps the tokens encrypted', async () => {
    const accounts = make();
    expect(await signIn(accounts)).toEqual({ name: 'mossbyte' });
    expect(accounts.list()).toEqual([{ id: 'uuid', name: 'mossbyte', face: 'data:face', active: true }]);
    expect(await accounts.player()).toEqual({ name: 'mossbyte', uuid: 'uuid', token: 'mc-secret', xuid: '42', clientId: 'client', demo: false });
    expect(asked.find((a) => a.url.endsWith('login_with_xbox'))!.body).toContain('XBL3.0 x=hash;xsts');
    const saved = await readFile(file, 'utf8');
    expect(saved).not.toContain('mc-secret');
    expect(saved).not.toContain('refresh-1');
  });

  it('is still signed in after a restart, and renews a token that is running out', async () => {
    replies.login_with_xbox = [[200, { access_token: 'old', expires_in: 60 }], [200, { access_token: 'new', expires_in: 86400 }]];
    await signIn(make());
    const accounts = make();
    await accounts.load();
    replies.token = [[200, { access_token: 'ms2', refresh_token: 'refresh-2' }]];
    expect((await accounts.player()).token).toBe('new');
    expect(asked.some((a) => a.body.includes('grant_type=refresh_token') && a.body.includes('refresh-1'))).toBe(true);
  });

  it('still plays offline with the last token', async () => {
    replies.login_with_xbox = [[200, { access_token: 'old', expires_in: 60 }]];
    const accounts = make();
    await signIn(accounts);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    expect((await accounts.player()).token).toBe('old');
  });

  it.each([
    ['authorize', [401, { XErr: 2148916233 }], 'no Xbox profile'],
    ['login_with_xbox', [403, {}], "hasn't approved"],
    ['profile', [404, {}], "doesn't own Minecraft"],
    ['token', [400, { error: 'authorization_declined' }], 'declined'],
  ] as [string, Reply, string][])('explains a failure at %s', async (step, reply, text) => {
    replies[step] = [reply];
    expect(await signIn(make())).toEqual({ error: expect.stringContaining(text) });
  });

  it('plays the demo without an account and says so when no client ID is set', async () => {
    expect((await make().player()).demo).toBe(true);
    await expect(make('').start(() => {})).rejects.toThrow('README');
  });
});

describe('without a keychain', () => {
  it('keeps a sign-in in the file, which only its owner can read, so it is still there after a restart', async () => {
    expect(await signIn(windowless())).toEqual({ name: 'mossbyte' });
    const saved = JSON.parse(await readFile(file, 'utf8')) as { accounts: { secret?: string; open?: unknown }[] };
    expect(saved.accounts[0]).toMatchObject({ open: { access: 'mc-secret', refresh: 'refresh-1' } });
    expect(saved.accounts[0]!.secret).toBeUndefined();
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);

    const again = windowless();
    await again.load();
    expect(again.list()).toEqual([{ id: 'uuid', name: 'mossbyte', face: undefined, active: true }]);
    expect((await again.player()).token).toBe('mc-secret');
  });

  it('shares that sign-in with the window, which keeps both copies up to date from then on', async () => {
    replies.login_with_xbox = [[200, { access_token: 'old', expires_in: 60 }], [200, { access_token: 'new', expires_in: 86400 }]];
    await signIn(windowless());

    const window = make();
    await window.load();
    replies.token = [[200, { access_token: 'ms2', refresh_token: 'refresh-2' }]];
    expect((await window.player()).token).toBe('new');
    expect(window.list()[0]!.face).toBe('data:face');

    const again = windowless();
    await again.load();
    expect((await again.player()).token).toBe('new');
    const saved = JSON.parse(await readFile(file, 'utf8')) as { accounts: { secret?: string; open?: unknown }[] };
    expect(saved.accounts[0]).toMatchObject({ open: { access: 'new', refresh: 'refresh-2' }, secret: expect.any(String) });
  });

  it('drops the encrypted copy when it renews the tokens, because that one is out of date then', async () => {
    replies.login_with_xbox = [[200, { access_token: 'old', expires_in: 60 }], [200, { access_token: 'new', expires_in: 60 }], [200, { access_token: 'newest', expires_in: 86400 }]];
    await signIn(windowless());
    const window = make();
    await window.load();
    replies.token = [[200, { access_token: 'ms2', refresh_token: 'refresh-2' }]];
    await window.player();

    const again = windowless();
    await again.load();
    replies.token = [[200, { access_token: 'ms3', refresh_token: 'refresh-3' }]];
    expect((await again.player()).token).toBe('newest');
    const saved = JSON.parse(await readFile(file, 'utf8')) as { accounts: { secret?: string; open?: unknown }[] };
    expect(saved.accounts[0]!.secret).toBeUndefined();

    const back = make();
    await back.load();
    expect((await back.player()).token).toBe('newest');
  });

  it("can't use an account that the window keeps in the keychain, says why, and leaves it as it is", async () => {
    await signIn(make());
    const before = await readFile(file, 'utf8');
    expect(before).not.toContain('mc-secret');

    const alone = windowless();
    await alone.load();
    expect(alone.list()).toEqual([{ id: 'uuid', name: 'mossbyte', face: 'data:face', active: true }]);
    await expect(alone.player()).rejects.toThrow("mossbyte was signed in from the XLauncher window, which keeps that in this computer's keychain");
    await alone.use('uuid');
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(JSON.parse(before));

    const window = make();
    await window.load();
    expect((await window.player()).token).toBe('mc-secret');
  });

  it('makes it usable everywhere by signing in to it once more without the window', async () => {
    await signIn(make());
    const alone = windowless();
    await alone.load();
    replies.login_with_xbox = [[200, { access_token: 'second', expires_in: 86400 }]];
    replies.token = [[200, { access_token: 'ms', refresh_token: 'refresh-9' }]];
    expect(await signIn(alone)).toEqual({ name: 'mossbyte' });
    expect(alone.list()).toEqual([{ id: 'uuid', name: 'mossbyte', face: 'data:face', active: true }]);
    expect((await alone.player()).token).toBe('second');
    const window = make();
    await window.load();
    expect((await window.player()).token).toBe('second');
  });
});
