import type { Account, DeviceCode } from '@shared/types';
import { readJson, writeJson } from './files';
import { HttpError, fetchJson, offlineMessage } from './http';
import type { Player } from './launch';

const LOGIN = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
const SCOPE = 'XboxLive.signin offline_access';
const MC = 'https://api.minecraftservices.com';

/** Encrypts secrets with the operating system's keychain. */
export interface Vault {
  available(): boolean;
  lock(text: string): string;
  unlock(text: string): string;
}

interface Saved {
  id: string;
  name: string;
  face?: string;
  xuid: string;
  /** Both tokens, encrypted. Missing when this computer offers no secure storage. */
  secret?: string;
  /**
   * Both tokens as they are, for a launcher that has no keychain to encrypt them with: the one xlmc
   * runs without a window. An account has this once it was signed in there, and from then on every
   * launcher keeps it up to date, so the account works in all of them.
   */
  open?: Secret;
  expires: number;
}
interface Secret {
  refresh: string;
  access: string;
}
interface Tokens {
  access_token: string;
  refresh_token: string;
}

export class SignInError extends Error {}

const form = (values: Record<string, string>): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(values).toString(),
});
const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
  body: JSON.stringify(body),
});

/** Microsoft explains itself in the body of a 400, so read that instead of only the status. */
async function login<T>(path: string, values: Record<string, string>, signal?: AbortSignal): Promise<T & { error?: string; error_description?: string }> {
  const url = `${LOGIN}/${path}`;
  const timeout = AbortSignal.timeout(20_000);
  const response = await globalThis
    .fetch(url, { ...form(values), signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
    .catch((cause: unknown) => {
      if (signal?.aborted) throw signal.reason;
      throw new Error(offlineMessage(url), { cause });
    });
  return (await response.json()) as T & { error?: string };
}

const XSTS: Record<string, string> = {
  2148916233: "This Microsoft account has no Xbox profile yet. Sign in once at minecraft.net, then try again.",
  2148916235: "Xbox Live isn't available in this account's country or region.",
  2148916236: 'This account needs an adult to confirm it on the Xbox site first.',
  2148916237: 'This account needs an adult to confirm it on the Xbox site first.',
  2148916238: 'This is a child account. An adult has to add it to a Microsoft family first.',
};

async function xbox(url: string, body: unknown): Promise<{ Token: string; DisplayClaims: { xui: { uhs: string; xid?: string }[] } }> {
  const response = await globalThis.fetch(url, { ...json(body), signal: AbortSignal.timeout(20_000) }).catch((cause: unknown) => {
    throw new Error(offlineMessage(url), { cause });
  });
  if (response.ok) return (await response.json()) as never;
  const detail = (await response.json().catch(() => ({}))) as { XErr?: number };
  throw new SignInError(XSTS[String(detail.XErr)] ?? `Xbox Live refused the sign-in (${response.status}).`);
}

export interface Session {
  id: string;
  name: string;
  xuid: string;
  skin?: string;
  access: string;
  expires: number;
}

/** Trades a Microsoft token for a Minecraft one: Xbox Live, then XSTS, then Minecraft. */
async function minecraftSession(msToken: string): Promise<Session> {
  const user = await xbox('https://user.auth.xboxlive.com/user/authenticate', {
    Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: `d=${msToken}` },
    RelyingParty: 'http://auth.xboxlive.com',
    TokenType: 'JWT',
  });
  const xsts = await xbox('https://xsts.auth.xboxlive.com/xsts/authorize', {
    Properties: { SandboxId: 'RETAIL', UserTokens: [user.Token] },
    RelyingParty: 'rp://api.minecraftservices.com/',
    TokenType: 'JWT',
  });
  const claims = xsts.DisplayClaims.xui[0];
  const mc = await fetchJson<{ access_token: string; expires_in: number }>(`${MC}/authentication/login_with_xbox`, {
    init: json({ identityToken: `XBL3.0 x=${claims?.uhs};${xsts.Token}` }),
  }).catch((error: unknown) => {
    if (error instanceof HttpError && error.status === 403) {
      throw new SignInError("Mojang hasn't approved this app's client ID yet. Ask for access at aka.ms/mce-reviewappid.");
    }
    throw error;
  });
  const profile = await fetchJson<{ id: string; name: string; skins?: { url: string; state: string }[] }>(`${MC}/minecraft/profile`, {
    init: { headers: { Authorization: `Bearer ${mc.access_token}` } },
  }).catch((error: unknown) => {
    if (error instanceof HttpError && error.status === 404) {
      throw new SignInError("This account doesn't own Minecraft: Java Edition, or has no player name yet.");
    }
    throw error;
  });
  return {
    id: profile.id,
    name: profile.name,
    xuid: claims?.xid ?? '',
    skin: profile.skins?.find((s) => s.state === 'ACTIVE')?.url.replace(/^http:/, 'https:'),
    access: mc.access_token,
    expires: Date.now() + mc.expires_in * 1000,
  };
}

export class Accounts {
  private saved: Saved[] = [];
  private active = '';
  /** Tokens for this run only, for computers without secure storage. */
  private readonly memory = new Map<string, Secret>();
  private attempt?: AbortController;

  constructor(
    private readonly file: string,
    private readonly clientId: string,
    private readonly vault: Vault,
    private readonly drawFace: (skinUrl: string) => Promise<string | undefined>,
    private readonly changed: (accounts: Account[]) => void,
    /** Whether every sign-in made here is also kept unencrypted in the file. For a launcher without a keychain. */
    private readonly keepOpen = false,
  ) {}

  get ready(): boolean {
    return !!this.clientId;
  }

  async load(): Promise<void> {
    const data = await readJson<{ active: string; accounts: Saved[] }>(this.file);
    this.saved = data?.accounts ?? [];
    this.active = data?.active ?? '';
  }

  list(): Account[] {
    return this.saved.map(({ id, name, face }) => ({ id, name, face, active: id === this.active }));
  }

  private async save(): Promise<void> {
    // Only its owner may read it: it can hold tokens that aren't encrypted.
    await writeJson(this.file, { active: this.active, accounts: this.saved }, 0o600);
    this.changed(this.list());
  }

  private secret(account: Saved): Secret | undefined {
    const kept = this.memory.get(account.id);
    if (kept) return kept;
    try {
      if (account.secret) return JSON.parse(this.vault.unlock(account.secret)) as Secret;
    } catch {
      // Locked by a keychain this launcher can't use. The open copy is the same, where there is one.
    }
    return account.open;
  }

  private async store(session: Session, refresh: string): Promise<void> {
    const secret: Secret = { refresh, access: session.access };
    this.memory.set(session.id, secret);
    const before = this.saved.find((a) => a.id === session.id);
    const face = (session.skin && (await this.drawFace(session.skin).catch(() => undefined))) || before?.face;
    const account: Saved = {
      id: session.id, name: session.name, xuid: session.xuid, face, expires: session.expires,
      // Left out without a keychain, and then the copy from before is dropped too: it holds the old tokens.
      secret: this.vault.available() ? this.vault.lock(JSON.stringify(secret)) : undefined,
      open: this.keepOpen || before?.open ? secret : undefined,
    };
    this.saved = before ? this.saved.map((a) => (a.id === account.id ? account : a)) : [...this.saved, account];
  }

  /** Starts a sign-in and returns the code to type on Microsoft's page. */
  async start(finished: (result: { name: string } | { error: string }) => void): Promise<DeviceCode> {
    if (!this.ready) throw new Error("Sign-in isn't set up in this build. The README explains how to add an Azure client ID.");
    this.cancel();
    const attempt = (this.attempt = new AbortController());
    const { signal } = attempt;
    const code = await login<{ device_code: string; user_code: string; verification_uri: string; expires_in: number; interval: number }>(
      'devicecode', { client_id: this.clientId, scope: SCOPE }, signal,
    );
    if (code.error) throw new Error(`Microsoft refused the client ID: ${code.error_description?.split(/\r?\n/)[0] ?? code.error}`);

    const wait = async () => {
      let pause = code.interval || 5;
      const end = Date.now() + code.expires_in * 1000;
      while (Date.now() < end) {
        await new Promise((go) => setTimeout(go, pause * 1000));
        if (signal.aborted) return;
        const reply = await login<Tokens>('token', {
          client_id: this.clientId, device_code: code.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        }, signal).catch(() => undefined);
        if (signal.aborted) return;
        if (!reply || reply.error === 'authorization_pending') continue;
        if (reply.error === 'slow_down') pause += 5;
        else if (reply.error === 'authorization_declined') throw new SignInError('The sign-in was declined.');
        else if (reply.error === 'expired_token') break;
        else if (reply.error) throw new SignInError(reply.error_description?.split(/\r?\n/)[0] ?? reply.error);
        else {
          const session = await minecraftSession(reply.access_token);
          if (signal.aborted) return;
          await this.store(session, reply.refresh_token);
          this.active = session.id;
          await this.save();
          return finished({ name: session.name });
        }
      }
      throw new SignInError('The code ran out. Get a new one and try again.');
    };
    wait().catch((error: unknown) => {
      if (!signal.aborted) finished({ error: error instanceof Error ? error.message : String(error) });
    });
    return { code: code.user_code, url: code.verification_uri, expiresAt: Date.now() + code.expires_in * 1000 };
  }

  cancel(): void {
    this.attempt?.abort();
    this.attempt = undefined;
  }

  async use(id: string): Promise<void> {
    if (!this.saved.some((a) => a.id === id)) return;
    this.active = id;
    await this.save();
  }

  async signOut(id: string): Promise<void> {
    this.memory.delete(id);
    this.saved = this.saved.filter((a) => a.id !== id);
    if (this.active === id) this.active = this.saved[0]?.id ?? '';
    await this.save();
  }

  /** The player to launch as. Without an account Minecraft runs as a demo. */
  async player(): Promise<Player> {
    const account = this.saved.find((a) => a.id === this.active);
    if (!account) return { name: 'Player', uuid: '0'.repeat(32), token: '0', xuid: '', clientId: '', demo: true };
    const make = (token: string, from: { id: string; name: string; xuid: string }): Player => ({
      name: from.name, uuid: from.id, token, xuid: from.xuid, clientId: this.clientId, demo: false,
    });
    const secret = this.secret(account);
    const expired = `Sign in to ${account.name} again in Settings to keep playing.`;
    if (!secret && account.secret && !this.vault.available()) {
      throw new Error(`${account.name} was signed in from the XLauncher window, which keeps that in this computer's keychain. It can't be read without the window, so sign in to ${account.name} here as well.`);
    }
    if (!secret) throw new Error(expired);
    if (account.expires - Date.now() > 10 * 60_000) return make(secret.access, account);

    let tokens: Awaited<ReturnType<typeof login<Tokens>>>;
    try {
      tokens = await login<Tokens>('token', { client_id: this.clientId, grant_type: 'refresh_token', refresh_token: secret.refresh, scope: SCOPE });
    } catch {
      // Offline. Single player still works with the old token.
      return make(secret.access, account);
    }
    if (tokens.error) throw new Error(expired);
    const session = await minecraftSession(tokens.access_token);
    await this.store(session, tokens.refresh_token ?? secret.refresh);
    await this.save();
    return make(session.access, session);
  }
}
