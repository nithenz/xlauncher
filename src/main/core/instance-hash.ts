import { createHash } from 'node:crypto';
import type { ContentKind, Instance } from '@shared/types';
import { enabledHashes } from './content';

/** Goes into every hash. Raise it when the recipe changes, so an old hash never passes for a new one. */
const RECIPE = 1;
const KINDS: ContentKind[] = ['mod', 'resourcepack', 'shader'];

/**
 * Identifies what an instance runs: the Minecraft version, the loader and the contents of everything
 * that is switched on. The same setup has the same hash on every computer, whatever its files are called.
 * Worlds, configs and settings don't count, because playing changes them.
 *
 * Null while the loader version is still open, which the first launch settles.
 */
export async function instanceHash({ id, mc, loader, loaderVersion }: Instance): Promise<string | null> {
  const vanilla = loader === 'vanilla';
  if (!vanilla && !loaderVersion) return null;
  // Without a loader, the game reads neither mods nor shaders.
  const kinds = vanilla ? KINDS.filter((k) => k === 'resourcepack') : KINDS;
  const content = await Promise.all(kinds.map(async (kind) => [kind, (await enabledHashes(id, kind)).sort()]));
  const setup = [RECIPE, mc, loader, vanilla ? '' : loaderVersion, content];
  return createHash('sha256').update(JSON.stringify(setup)).digest('hex');
}
