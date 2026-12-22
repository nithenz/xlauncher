import { LOADER_NAMES, LOADERS, type Instance, type Settings } from './types';
import { newestVersion } from './versions';

/** When an instance was last played. One that never was takes the closest thing it has. */
const played = (i: Instance): number => i.lastPlayed ?? i.created;

/** The latest or the newest first. */
const ORDERS: Record<Settings['sort'], (a: Instance, b: Instance) => number> = {
  played: (a, b) => played(b) - played(a),
  created: (a, b) => b.created - a.created,
  opened: (a, b) => (b.lastOpened ?? played(b)) - (a.lastOpened ?? played(a)),
  version: (a, b) => newestVersion(a.mc, b.mc) || played(b) - played(a),
};

export const sortInstances = (instances: Instance[], by: Settings['sort']): Instance[] => [...instances].sort(ORDERS[by]);

/** The pinned ones before the others. Both keep the order they are in. */
export const pinnedFirst = (instances: Instance[]): Instance[] =>
  [...instances.filter((i) => i.pinned), ...instances.filter((i) => !i.pinned)];

/** The periods up to now, the latest first, each with when it began. A time belongs to the first one that began before it. */
function periods(now: number): [title: string, from: number][] {
  const today = new Date(now);
  const [year, month, date] = [today.getFullYear(), today.getMonth(), today.getDate()];
  // Weeks begin on Monday.
  const weekday = (today.getDay() + 6) % 7;
  return [
    ['Today', +new Date(year, month, date)],
    ['This week', +new Date(year, month, date - weekday)],
    ['This month', +new Date(year, month, 1)],
    ['Last month', +new Date(year, month - 1, 1)],
    ['This year', +new Date(year, 0, 1)],
    ['Earlier', -Infinity],
  ];
}

export interface InstanceGroup {
  /** Without one, the instances are not grouped. */
  title?: string;
  instances: Instance[];
}

/** Divides instances into groups with a title. The pinned ones are the first group. In a group they keep the order they are in. */
export function groupInstances(instances: Instance[], by: Settings['group'], now: number): InstanceGroup[] {
  if (by === 'none') return [{ instances: pinnedFirst(instances) }];
  const since = periods(now);
  const titleOf = (i: Instance): string => {
    if (i.pinned) return 'Pinned';
    if (by === 'loader') return LOADER_NAMES[i.loader];
    if (by === 'version') return i.mc;
    const { lastPlayed } = i;
    return lastPlayed ? since.find(([, from]) => lastPlayed >= from)![0] : 'Not played';
  };
  const groups = Map.groupBy(instances, titleOf);
  const titles = {
    played: () => [...since.map(([title]) => title), 'Not played'],
    loader: () => LOADERS.map((l) => LOADER_NAMES[l]),
    version: () => [...new Set(instances.map((i) => i.mc))].sort(newestVersion),
  }[by]();
  return ['Pinned', ...titles].flatMap((title) => {
    const found = groups.get(title);
    return found ? [{ title, instances: found }] : [];
  });
}
