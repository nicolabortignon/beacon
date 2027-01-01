// A list loaded a page at a time (who reacted, seen by, voters), run against React and the network
// with pagedList.ts: the first page, pull to refresh, the next page at the end, and stale answers
// ignored. A new loader (another filter) starts the list again.

import type { Page } from '@beacon/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ApiResult } from '../api';
import { canLoadMoreItems, createListReducer, initialListState, type ListAction, type ListRequest, type ListState } from '../pagedList';

export interface PagedList<T> {
  readonly state: ListState<T>;
  readonly refresh: () => void;
  readonly loadMore: () => void;
  readonly retry: () => void;
}

/** `load` fetches a page (a null cursor is the first); keep it stable (useCallback), as a new one starts again. */
export function usePagedList<T>(load: (cursor: string | null, signal: AbortSignal) => Promise<ApiResult<Page<T>>>, keyOf: (item: T) => string): PagedList<T> {
  const keyRef = useRef(keyOf);
  useEffect(() => {
    keyRef.current = keyOf;
  });
  const reducer = useMemo(() => createListReducer<T>((item) => keyRef.current(item)), []);
  const [state, setState] = useState<ListState<T>>(initialListState);
  const latest = useRef(state);
  const requests = useRef(0);
  const inFlight = useRef<AbortController | null>(null);

  const dispatch = useCallback(
    (action: ListAction<T>): boolean => {
      const next = reducer(latest.current, action);
      if (next === latest.current) return false;
      latest.current = next;
      setState(next);
      return true;
    },
    [reducer],
  );

  const run = useCallback(
    async (request: ListRequest, cursor: string | null) => {
      const requestId = requests.current + 1;
      if (!dispatch({ type: 'start', request, requestId, query: '' })) return;
      requests.current = requestId;
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      const result = await load(cursor, controller.signal);
      if (result.ok) dispatch({ type: 'page', requestId, page: result.data });
      else if (result.error.kind !== 'aborted') dispatch({ type: 'failed', requestId, error: result.error });
    },
    [dispatch, load],
  );

  useEffect(() => {
    run('search', null);
    return () => inFlight.current?.abort();
  }, [run]);

  return {
    state,
    refresh: useCallback(() => {
      run('refresh', null);
    }, [run]),
    loadMore: useCallback(() => {
      if (canLoadMoreItems(latest.current)) run('load-more', latest.current.nextCursor);
    }, [run]),
    retry: useCallback(() => {
      const current = latest.current;
      if (current.request === 'load-more') run('load-more', current.nextCursor);
      else run(current.items.length > 0 ? 'refresh' : 'search', null);
    }, [run]),
  };
}
