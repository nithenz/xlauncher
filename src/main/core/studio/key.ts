import { rm } from 'node:fs/promises';
import type { StudioKey } from '@shared/types';
import type { Vault } from '../auth';
import { readJson, writeJson } from '../files';

/**
 * The player's Anthropic API key, which the AI in Studio works with.
 *
 * It is kept the way sign-ins are: encrypted with the system's keychain where the launcher has one,
 * which is the desktop app. The launcher that xlmc runs without a window has none, so a key given
 * there is kept as it is, in a file that only its owner can read. Either launcher can use that one.
 * Nothing ever gives the key back: the launcher only says that there is one, and how it ends.
 */

interface Saved {
  /** The key, encrypted by the keychain. */
  secret?: string;
  /** The key as it is, from a launcher without a keychain. */
  open?: string;
  hint: string;
}

/** Anthropic's keys all start like this. Checking for it catches a key of another service, or half a key. */
const SHAPE = /^sk-ant-[\x21-\x7e]{16,480}$/;

export class StudioKeyStore {
  constructor(private readonly file: string, private readonly vault: Vault) {}

  private async saved(): Promise<Saved | undefined> {
    const saved = await readJson<Saved>(this.file);
    return saved && (typeof saved.secret === 'string' || typeof saved.open === 'string') ? saved : undefined;
  }

  private kept(saved: Saved): NonNullable<StudioKey['kept']> {
    return typeof saved.open === 'string' ? 'file' : 'keychain';
  }

  async info(): Promise<StudioKey> {
    const saved = await this.saved();
    return saved ? { set: true, hint: typeof saved.hint === 'string' ? saved.hint : undefined, kept: this.kept(saved) } : { set: false };
  }

  async set(key: unknown): Promise<StudioKey> {
    const text = typeof key === 'string' ? key.trim() : '';
    if (!SHAPE.test(text)) throw new Error("That isn't an Anthropic API key. They start with sk-ant- and come from console.anthropic.com.");
    const hint = `…${text.slice(-4)}`;
    const saved: Saved = this.vault.available() ? { secret: this.vault.lock(text), hint } : { open: text, hint };
    // Only its owner may read it: without a keychain it holds the key as it is.
    await writeJson(this.file, saved, 0o600);
    return { set: true, hint, kept: this.kept(saved) };
  }

  clear(): Promise<void> {
    return rm(this.file, { force: true });
  }

  /** The key itself, for the one place that sends it to Anthropic. */
  async get(): Promise<string> {
    const saved = await this.saved();
    if (!saved) throw new Error('Studio needs an Anthropic API key before the AI can work. Add one first.');
    if (typeof saved.open === 'string') return saved.open;
    try {
      return this.vault.unlock(saved.secret!);
    } catch {
      throw new Error(this.vault.available()
        ? "The Anthropic API key can't be read from this computer's keychain any more. Add it again."
        : "The Anthropic API key was added in the XLauncher window, which keeps it in this computer's keychain. It can't be read without the window, so add it here as well, or open XLauncher.");
    }
  }
}
