import { mkdtemp, readFile } from 'node:fs/promises';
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
