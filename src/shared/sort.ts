import type { Instance, Settings } from './types';

/** When an instance was last played, created or opened. One that never was takes the closest thing it has. */
function when(i: Instance, by: Settings['sort']): number {
  if (by === 'created') return i.created;
  const played = i.lastPlayed ?? i.created;
  return by === 'opened' ? (i.lastOpened ?? played) : played;
}

/** The latest first. */
export const sortInstances = (instances: Instance[], by: Settings['sort']): Instance[] =>
  [...instances].sort((a, b) => when(b, by) - when(a, by));

/** The pinned ones before the others. Both keep the order they are in. */
export const pinnedFirst = (instances: Instance[]): Instance[] =>
  [...instances.filter((i) => i.pinned), ...instances.filter((i) => !i.pinned)];
