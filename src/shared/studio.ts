import { LOADER_NAMES, type Instance, type StudioRun, type StudioRunEvent } from './types';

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

/**
 * A run with what an event says about it taken in. This is how something that follows the events keeps
 * the whole run: a step arrives when it starts and again when it changes, by the same id. What the AI
 * is saying isn't part of the run until it is done, so that event leaves the run as it is.
 */
export function runWith(run: StudioRun, event: StudioRunEvent): StudioRun {
  if (event.type === 'run') return event.run;
  if (event.runId !== run.id || event.type === 'text') return run;
  if (event.type === 'usage') return { ...run, usage: event.usage };
  const known = run.steps.some((step) => step.id === event.step.id);
  return { ...run, steps: known ? run.steps.map((step) => (step.id === event.step.id ? event.step : step)) : [...run.steps, event.step] };
}

/** The id a new item or block gets from its name: "Ruby Sword" is ruby_sword. Empty when the name has no letter or digit. */
export function thingIdFor(name: string): string {
  return name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48).replace(/_+$/, '');
}
