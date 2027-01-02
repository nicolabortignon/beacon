// The directory's matches for Add people (Bellatrix), against React and the network: a search as the
// text changes, its next pages, and only the people listed who aren't in the chat. The directory
// lists 25 people a page, so a page can offer nobody, and an empty list can't be scrolled to ask for
// more: then it asks for the next page itself, until someone shows or the pages run out.

import type { UserSummary } from '@beacon/core';
import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import { listUsers } from '../accountsApi';
import type { ApiClient } from '../api';
import { SEARCH_DEBOUNCE_MS, canLoadMore, directoryReducer, initialDirectoryState, normalizeQuery, type DirectoryQuery, type DirectoryRequest, type DirectoryState } from '../directory';
import { needsNextPage } from './addPeople';

export interface AddPeopleMatches {
  /** The directory's answer so far: what the list says when it offers nobody (`noOneShown`). */
  readonly directory: DirectoryState;
  /** The people it lists who aren't in the chat, in its order. */
  readonly people: readonly UserSummary[];
  /** The end of the list was reached: asks for the next page, if there is one. */
  readonly loadMore: () => void;
  /** Asks again for what failed: the search, or the next page. */
  readonly retry: () => void;
}

export function useAddPeopleMatches(api: ApiClient, text: string, isInIt: (userId: string) => boolean): AddPeopleMatches {
  const [directory, dispatch] = useReducer(directoryReducer, initialDirectoryState);
  const requestCount = useRef(0);
  const inFlight = useRef<AbortController | null>(null);

  const run = useCallback(
    async (request: DirectoryRequest, query: DirectoryQuery, cursor: string | null) => {
      // A next page is asked for from the end of the list and by this hook itself: once is enough,
      // and it never calls off a search or a page already on its way.
      if (request === 'load-more' && inFlight.current !== null) return;
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      const requestId = ++requestCount.current;
      dispatch({ type: 'start', request, query, requestId });
      const result = await listUsers(api, { q: query.q, cursor }, controller.signal);
      if (inFlight.current === controller) inFlight.current = null;
      if (result.ok) dispatch({ type: 'page', requestId, page: result.data });
      else if (result.error.kind !== 'aborted') dispatch({ type: 'failed', requestId, error: result.error });
    },
    [api],
  );
  useEffect(() => () => inFlight.current?.abort(), []);

  const query = normalizeQuery(text);
  useEffect(() => {
    const timer = setTimeout(() => void run('search', { q: query }, null), query === '' ? 0 : SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, run]);

  const people = useMemo(() => directory.items.filter((person) => !isInIt(person.id)), [directory.items, isInIt]);

  const askForMore = needsNextPage(directory, people.length);
  useEffect(() => {
    if (askForMore) void run('load-more', directory.query, directory.nextCursor);
  }, [askForMore, run, directory.query, directory.nextCursor]);

  return {
    directory,
    people,
    loadMore: () => {
      if (canLoadMore(directory)) void run('load-more', directory.query, directory.nextCursor);
    },
    retry: () => void (directory.request === 'load-more' ? run('load-more', directory.query, directory.nextCursor) : run('search', directory.query, null)),
  };
}
