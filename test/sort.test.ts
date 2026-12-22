import { describe, expect, it } from 'vitest';
import { pinnedFirst, sortInstances } from '../src/shared/sort';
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
