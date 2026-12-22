import { infiniteQueryOptions, keepPreviousData, QueryClient, queryOptions, skipToken } from '@tanstack/react-query';
import type { SearchQuery, SearchResult } from '@shared/types';
import { xl } from './api';

const MINUTE = 60_000;

/**
 * Keeps what was fetched until the app closes or a day has passed. A page opens with that at once. If it is
 * older than ten minutes, a newer copy is fetched meanwhile.
 */
export const cache = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10 * MINUTE,
      gcTime: 24 * 60 * MINUTE,
      // The main process already tries again, and says what is wrong when there is no connection.
      retry: false,
      networkMode: 'always',
      refetchOnReconnect: true,
    },
  },
});

export type Search = Omit<SearchQuery, 'offset'>;

/** Where the next page starts, if there is one. */
export function nextOffset(pages: SearchResult[]): number | undefined {
  const last = pages.at(-1);
  const next = pages.reduce((sum, page) => sum + page.hits.length, 0);
  return last?.hits.length && next < last.total ? next : undefined;
}

/** A search on Modrinth, page by page. Searches that would find the same share one entry. */
export function searchPages(search: Search) {
  const query = { ...search, text: search.text.trim(), categories: [...search.categories].sort() };
  return infiniteQueryOptions({
    queryKey: ['search', query],
    queryFn: ({ pageParam }) => xl.search({ ...query, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (_last, pages) => nextOffset(pages),
    // The results of the last search stay until the next ones are there.
    placeholderData: keepPreviousData,
  });
}

/** The projects an instance has. They are read from this computer, so every look checks again. */
export const installedIn = (id: string | undefined) => queryOptions({
  queryKey: ['installed', id],
  queryFn: id ? () => xl.installedProjects(id) : skipToken,
  staleTime: 0,
});
