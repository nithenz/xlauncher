import { LOADER_NAMES, LOADERS, type Loader, type Settings } from './types';
import { newestVersion } from './versions';

/** What an instance and a server have in common to arrange them by. An instance is played and a server is started. */
export interface Listed {
  mc: string;
  loader: Loader;
  created: number;
  lastPlayed?: number;
  lastStarted?: number;
  lastOpened?: number;
  pinned?: boolean;
}

const lastUsed = (i: Listed): number | undefined => i.lastPlayed ?? i.lastStarted;
/** When it was last played or started. One that never was takes the closest thing it has. */
const used = (i: Listed): number => lastUsed(i) ?? i.created;

/** The latest or the newest first. */
const ORDERS: Record<Settings['sort'], (a: Listed, b: Listed) => number> = {
  played: (a, b) => used(b) - used(a),
  created: (a, b) => b.created - a.created,
  opened: (a, b) => (b.lastOpened ?? used(b)) - (a.lastOpened ?? used(a)),
  version: (a, b) => newestVersion(a.mc, b.mc) || used(b) - used(a),
};

export const sortItems = <T extends Listed>(items: T[], by: Settings['sort']): T[] => [...items].sort(ORDERS[by]);

/** The pinned ones before the others. Both keep the order they are in. */
export const pinnedFirst = <T extends Listed>(items: T[]): T[] =>
  [...items.filter((i) => i.pinned), ...items.filter((i) => !i.pinned)];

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

export interface ItemGroup<T> {
  /** Without one, the items are not grouped. */
  title?: string;
  items: T[];
}

/**
 * Divides instances or servers into groups with a title. The pinned ones are the first group. In a group they keep the
 * order they are in. Never is the title for the ones that were never played or started.
 */
export function groupItems<T extends Listed>(items: T[], by: Settings['group'], now: number, never: string): ItemGroup<T>[] {
  if (by === 'none') return [{ items: pinnedFirst(items) }];
  const since = periods(now);
  const titleOf = (i: T): string => {
    if (i.pinned) return 'Pinned';
    if (by === 'loader') return LOADER_NAMES[i.loader];
    if (by === 'version') return i.mc;
    const last = lastUsed(i);
    return last ? since.find(([, from]) => last >= from)![0] : never;
  };
  const groups = Map.groupBy(items, titleOf);
  const titles = {
    played: () => [...since.map(([title]) => title), never],
    loader: () => LOADERS.map((l) => LOADER_NAMES[l]),
    version: () => [...new Set(items.map((i) => i.mc))].sort(newestVersion),
  }[by]();
  return ['Pinned', ...titles].flatMap((title) => {
    const found = groups.get(title);
    return found ? [{ title, items: found }] : [];
  });
}
