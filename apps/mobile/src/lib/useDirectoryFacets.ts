// The People directory's filter choices (Canopus): the departments and locations, with how many
// people each has, for the filters in use. They only offer choices, so loading or failing never
// holds up the list. Choices are only ever those of the filters in use: the locations of the whole
// organisation aren't what a department offers, and choosing one of them could lead nowhere. So
// while the right ones load, or if they can't be, the pickers offer only "All" and the value chosen.

import type { DirectoryFacets, DirectoryFilters } from '@beacon/core';
import { useCallback, useEffect, useReducer } from 'react';
import type { ApiError, ApiResult } from './api';

export type DirectoryFacetsLoader = (filters: DirectoryFilters, signal: AbortSignal) => Promise<ApiResult<DirectoryFacets>>;

export interface DirectoryFacetsFailure {
  readonly error: ApiError;
  /** Differs from one failure to the next, so the same error twice in a row can be read out again. */
  readonly attempt: number;
}

export interface DirectoryFacetsResult {
  /** The choices for the filters in use, once they've arrived; null while they load or when they couldn't be loaded. */
  readonly facets: DirectoryFacets | null;
  /** Whether the choices for the filters in use are being asked for. */
  readonly loading: boolean;
  /**
   * Why the choices for the filters in use couldn't be loaded; null once they have, or when the
   * filters change. Kept while they're asked for again, until the answer comes.
   */
  readonly failure: DirectoryFacetsFailure | null;
  /** Forgets the choices loaded so far and asks again: pulling the list to refresh, or Try again. */
  readonly reload: () => void;
}

/** Which choices an answer holds: the server ignores case, so "engines" asks for the same as "Engines". */
const cacheKey = (department: string | undefined, location: string | undefined) =>
  `${department?.toLowerCase() ?? ''}\u0000${location?.toLowerCase() ?? ''}`;

interface FacetsState {
  /** The choices loaded, by `cacheKey`, since the last reload. */
  readonly loaded: ReadonlyMap<string, DirectoryFacets>;
  /** The filters whose choices are being asked for, if any. */
  readonly loading: string | null;
  /** The last request that failed, and the reload it was made after. */
  readonly failed: { readonly key: string; readonly reloads: number; readonly error: ApiError } | null;
  readonly reloads: number;
}

type FacetsAction =
  | { readonly type: 'start'; readonly key: string }
  | { readonly type: 'loaded'; readonly key: string; readonly facets: DirectoryFacets }
  | { readonly type: 'failed'; readonly key: string; readonly error: ApiError }
  | { readonly type: 'reload' };

const initialState: FacetsState = { loaded: new Map(), loading: null, failed: null, reloads: 0 };

function facetsReducer(state: FacetsState, action: FacetsAction): FacetsState {
  switch (action.type) {
    case 'start': {
      // Asking again after a reload (Try again) keeps the failure on show until the answer; asking
      // for other filters, or for these again after choosing others, starts afresh.
      const retrying = state.failed !== null && state.failed.key === action.key && state.failed.reloads !== state.reloads;
      return { ...state, loading: action.key, failed: retrying ? state.failed : null };
    }
    case 'loaded':
      return { ...state, loaded: new Map(state.loaded).set(action.key, action.facets), loading: null, failed: null };
    case 'failed':
      return { ...state, loading: null, failed: { key: action.key, reloads: state.reloads, error: action.error } };
    case 'reload':
      return { ...state, loaded: new Map(), reloads: state.reloads + 1 };
  }
}

/**
 * Loads the filter choices for `filters` (normalised, as `directoryFilters` leaves them), once per
 * combination while the screen is open; a change of filters cancels the request for the last one.
 */
export function useDirectoryFacets(load: DirectoryFacetsLoader, filters: DirectoryFilters): DirectoryFacetsResult {
  const { department, location } = filters;
  const [state, dispatch] = useReducer(facetsReducer, initialState);
  const key = cacheKey(department, location);
  const facets = state.loaded.get(key) ?? null;
  const loaded = facets !== null;

  useEffect(() => {
    if (loaded) return;
    const controller = new AbortController();
    const filtersInUse: DirectoryFilters = {
      ...(department !== undefined ? { department } : {}),
      ...(location !== undefined ? { location } : {}),
    };
    dispatch({ type: 'start', key });
    void load(filtersInUse, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      dispatch(result.ok ? { type: 'loaded', key, facets: result.data } : { type: 'failed', key, error: result.error });
    });
    return () => controller.abort();
  }, [load, key, department, location, loaded, state.reloads]);

  const reload = useCallback(() => dispatch({ type: 'reload' }), []);

  const failed = facets === null && state.failed !== null && state.failed.key === key ? state.failed : null;
  return {
    facets,
    loading: facets === null && state.loading === key,
    failure: failed === null ? null : { error: failed.error, attempt: failed.reloads },
    reload,
  };
}
