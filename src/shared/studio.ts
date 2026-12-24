import { LOADER_NAMES, type Instance } from './types';

/** The first Minecraft that isn't obfuscated is 26.1. Versions before it were all 1.x, or snapshots named by week. */
const FIRST_YEAR = 26;

/**
 * Why Studio can't make a mod for an instance, or nothing when it can. One loader and one era so
 * far: Fabric, on the versions that a mod builds for without Gradle. Others are to follow.
 */
export function studioCannot({ name, mc, loader }: Pick<Instance, 'name' | 'mc' | 'loader'>): string | undefined {
  if (loader === 'vanilla') return `Studio makes mods for Fabric so far, and ${name} has no mod loader.`;
  if (loader !== 'fabric') return `Studio makes mods for Fabric so far, and ${name} uses ${LOADER_NAMES[loader]}.`;
  const year = Number(/^(\d+)\.\d/.exec(mc)?.[1]);
  if (!(year >= FIRST_YEAR)) return `Studio makes mods for Minecraft 26.1 and newer so far, and ${name} is on ${mc}.`;
  return undefined;
}
