import type {SearchResults, SearchType} from '@beacon/core';
import {infiniteQueryOptions} from '@tanstack/react-query';
import {api, contractData} from '../lib/api';

/** Results asked for at a time: the server's default page size. */
export const SEARCH_PAGE_SIZE = 20;

/**
 * Beacon's search API (Capella). Every call is typed from the server's OpenAPI contract
 * (@beacon/api). The server filters by what the caller may see, and answers with plain text and
 * highlight ranges, never HTML.
 */
export const searchApi = {
  search: (
    {
      q,
      type,
      cursor,
      limit = SEARCH_PAGE_SIZE
    }: {q: string; type: SearchType; cursor?: string | null; limit?: number},
    signal?: AbortSignal
  ): Promise<SearchResults> =>
    contractData(
      api.GET('/api/v1/search', {
        // `all` is the server's default, so it stays out of the request.
        params: {
          query: {q, type: type === 'all' ? undefined : type, cursor: cursor || undefined, limit}
        },
        signal
      })
    )
};

/** A search (`GET /search`), loaded a page at a time. */
export function searchQuery(q: string, type: SearchType) {
  return infiniteQueryOptions({
    queryKey: ['search', q, type],
    queryFn: ({pageParam, signal}) => searchApi.search({q, type, cursor: pageParam}, signal),
    initialPageParam: null as string | null,
    getNextPageParam: page => page.nextCursor
  });
}
