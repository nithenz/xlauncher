import { describe, expect, it } from 'vitest';
import { groupInstances, pinnedFirst, sortInstances } from '../src/shared/sort';
import type { Instance } from '../src/shared/types';

const instance = (id: string, times: Pick<Instance, 'created' | 'lastPlayed' | 'lastOpened'>) => ({ id, ...times }) as Instance;
const instances = [
  instance('old favorite', { created: 1, lastPlayed: 9, lastOpened: 4 }),
  instance('looked at', { created: 2, lastPlayed: 3, lastOpened: 10 }),
  instance('played before opening counted', { created: 4, lastPlayed: 6 }),
  instance('just made', { created: 8 }),
];
const order = (by: Parameters<typeof sortInstances>[1]) => sortInstances(instances, by).map((i) => i.id);

describe('sorting instances', () => {
  it('puts the last played first, with one that was never played where it was created', () => {
    expect(order('played')).toEqual(['old favorite', 'just made', 'played before opening counted', 'looked at']);
  });

  it('puts the last created first', () => {
    expect(order('created')).toEqual(['just made', 'played before opening counted', 'looked at', 'old favorite']);
  });

  it('puts the last opened first, with one that was never opened where it was played or created', () => {
    expect(order('opened')).toEqual(['looked at', 'just made', 'played before opening counted', 'old favorite']);
  });

  it('puts the newest game version first, and the last played first among the same version', () => {
    const versions = ['1.21.1', '1.9', '1.21.1', '26.1'];
    expect(sortInstances(instances.map((i, n) => ({ ...i, mc: versions[n]! })), 'version').map((i) => i.id))
      .toEqual(['just made', 'old favorite', 'played before opening counted', 'looked at']);
  });

  it('leaves the list it was given alone', () => {
    const before = [...instances];
    order('created');
    expect(instances).toEqual(before);
  });
});

describe('pinned instances', () => {
  it('go first, and keep the picked order among themselves and the others', () => {
    const pinned = instances.map((i) => ({ ...i, pinned: i.id === 'looked at' || i.id === 'just made' }));
    expect(pinnedFirst(sortInstances(pinned, 'played')).map((i) => i.id))
      .toEqual(['just made', 'looked at', 'old favorite', 'played before opening counted']);
  });
});

describe('grouping instances', () => {
  /** The groups as "title: ids". */
  const groups = (list: Partial<Instance>[], by: Parameters<typeof groupInstances>[1], now = 0) =>
    groupInstances(list as Instance[], by, now).map((g) => `${g.title}: ${g.instances.map((i) => i.id).join(', ')}`);
  const at = (date: string) => +new Date(`${date}T12:00`);
  const playedOn = (...dates: string[]) => dates.map((id) => ({ id, created: 0, lastPlayed: at(id) }));

  it('divides them by when they were played', () => {
    // A Tuesday.
    const list = playedOn('2026-12-22', '2026-12-21', '2026-12-20', '2026-12-01', '2026-11-30', '2026-10-31', '2026-01-01', '2025-12-31');
    expect(groups(list, 'played', at('2026-12-22'))).toEqual([
      'Today: 2026-12-22',
      'This week: 2026-12-21',
      'This month: 2026-12-20, 2026-12-01',
      'Last month: 2026-11-30',
      'This year: 2026-10-31, 2026-01-01',
      'Earlier: 2025-12-31',
    ]);
  });

  it('knows a week that began last month, and a month that was last year', () => {
    // A Friday.
    expect(groups(playedOn('2027-01-01', '2026-12-28', '2026-12-27', '2026-11-30'), 'played', at('2027-01-01')))
      .toEqual(['Today: 2027-01-01', 'This week: 2026-12-28', 'Last month: 2026-12-27', 'Earlier: 2026-11-30']);
  });

  it('puts the ones that were never played last, whenever they were created', () => {
    expect(groups([{ id: 'just made', created: at('2026-12-22') }, ...playedOn('2025-01-01'), { id: 'made before', created: at('2026-11-02') }], 'played', at('2026-12-22')))
      .toEqual(['Earlier: 2025-01-01', 'Not played: just made, made before']);
  });

  it('divides them by modloader and by game version, and keeps the order they are in', () => {
    const list: Partial<Instance>[] = [
      { id: 'a', loader: 'neoforge', mc: '1.21.1' }, { id: 'b', loader: 'vanilla', mc: 'b1.7.3' },
      { id: 'c', loader: 'fabric', mc: '26.1' }, { id: 'd', loader: 'neoforge', mc: '1.21.1' }, { id: 'e', loader: 'vanilla', mc: '1.9' },
    ];
    expect(groups(list, 'loader')).toEqual(['Vanilla: b, e', 'Fabric: c', 'NeoForge: a, d']);
    expect(groups(list, 'version')).toEqual(['26.1: c', '1.21.1: a, d', '1.9: e', 'b1.7.3: b']);
  });

  it('gives the pinned ones a group of their own at the top', () => {
    const list: Partial<Instance>[] = [{ id: 'a', loader: 'fabric' }, { id: 'b', loader: 'forge', pinned: true }, { id: 'c', loader: 'fabric', pinned: true }];
    expect(groups(list, 'loader')).toEqual(['Pinned: b, c', 'Fabric: a']);
  });

  it('gives one group without a title when they are not grouped, with the pinned ones first', () => {
    expect(groups([{ id: 'a' }, { id: 'b', pinned: true }], 'none')).toEqual(['undefined: b, a']);
  });
});
