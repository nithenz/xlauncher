import { InfiniteQueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SearchQuery, SearchResult } from '@shared/types';

const ask = vi.fn<(query: SearchQuery) => Promise<SearchResult>>();
vi.stubGlobal('window', { xl: { search: ask } });
const { cache, nextOffset, searchPages } = await import('../src/renderer/src/cache');

const MINUTE = 60_000;
const page = (offset: number, count = 20, total = 45) =>
  ({ total, hits: Array.from({ length: count }, (_, i) => ({ id: `p${offset + i}` })) }) as SearchResult;
const packs = { type: 'modpack', text: '', categories: [], sort: 'follows' } as const;

/** Looks at a search the way an open page does. */
function open(search: Parameters<typeof searchPages>[0] = { ...packs, categories: [] }) {
  const observer = new InfiniteQueryObserver(cache, searchPages(search));
  const close = observer.subscribe(() => {});
  return { close, observer, count: () => observer.getCurrentResult().data?.pages.flatMap((p) => p.hits).length };
}
const settle = () => vi.advanceTimersByTimeAsync(1);

beforeEach(() => {
  vi.useFakeTimers();
  ask.mockReset().mockImplementation(async ({ offset }) => page(offset, Math.min(20, 45 - offset)));
});
afterEach(() => {
  cache.clear();
  vi.useRealTimers();
});

describe('searches that are kept', () => {
  it('asks nothing when a page is opened again soon', async () => {
    const first = open();
    await settle();
    first.close();
    await vi.advanceTimersByTimeAsync(9 * MINUTE);
    const again = open();
    expect(again.count()).toBe(20);
    await settle();
    expect(ask).toHaveBeenCalledTimes(1);
    again.close();
  });

  it('shows old results at once and fetches newer ones meanwhile', async () => {
    const first = open();
    await settle();
    first.close();
    await vi.advanceTimersByTimeAsync(3 * 60 * MINUTE);
    ask.mockImplementation(async () => page(100, 5, 5));
    const again = open();
    expect(again.count()).toBe(20);
    await settle();
    expect(ask).toHaveBeenCalledTimes(2);
    expect(again.count()).toBe(5);
    again.close();
  });

  it('keeps old results when fetching newer ones fails', async () => {
    const first = open();
    await settle();
    first.close();
    await vi.advanceTimersByTimeAsync(11 * MINUTE);
    ask.mockRejectedValue(new Error('offline'));
    const again = open();
    await settle();
    expect(ask).toHaveBeenCalledTimes(2);
    expect(again.count()).toBe(20);
    again.close();
  });

  it('asks once for searches that would find the same', async () => {
    const pages = [
      open({ type: 'mod', text: 'sodium', categories: ['magic', 'food'], sort: 'relevance', mc: '1.21.1', loader: 'fabric' }),
      open({ type: 'mod', text: ' sodium ', categories: ['food', 'magic'], sort: 'relevance', mc: '1.21.1', loader: 'fabric' }),
    ];
    await settle();
    expect(ask).toHaveBeenCalledTimes(1);
    pages.forEach((p) => p.close());
  });

  it('leaves trying again to the main process', async () => {
    ask.mockRejectedValue(new Error('offline'));
    const first = open();
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(first.observer.getCurrentResult().error?.message).toBe('offline');
    first.close();
  });
});

describe('the next page', () => {
  it('starts after what is there and ends with the last result', async () => {
    const first = open();
    await settle();
    await first.observer.fetchNextPage();
    await first.observer.fetchNextPage();
    expect(ask.mock.calls.map(([q]) => q.offset)).toEqual([0, 20, 40]);
    expect(first.count()).toBe(45);
    expect(first.observer.getCurrentResult().hasNextPage).toBe(false);
    first.close();
  });

  it('is not offered after an empty page', () => {
    expect(nextOffset([])).toBeUndefined();
    expect(nextOffset([page(0)])).toBe(20);
    expect(nextOffset([page(0), page(20, 0)])).toBeUndefined();
  });
});
