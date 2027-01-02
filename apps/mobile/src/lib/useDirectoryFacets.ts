// The People directory's filter choices (Canopus): the departments and locations, with how many
// people each has, for the filters in use. They only offer choices, so loading or failing never
// holds up the list. Choices are only ever those of the filters in use: the locations of the whole
// organisation aren't what a department offers, and choosing one of them could lead nowhere. But
// the departments depend only on the location, and the locations only on the department, so while
// the right ones load, a list an earlier answer already holds for the other filter in use stays.
// Otherwise, while they load, or if they can't be, a picker offers only "All" and the value chosen.

import type { DirectoryFacet, DirectoryFacets, DirectoryFilters } from '@beacon/core';
import { useCallback, useEffect, useReducer } from 'react';
import type { ApiError, ApiResult } from './api';

export type DirectoryFacetsLoader = (filters: DirectoryFilters, signal: AbortSignal) => Promise<ApiResult<DirectoryFacets>>;

export interface DirectoryFacetsFailure {
  readonly error: ApiError;
  /** Differs from one failure to the next, so the same error twice in a row can be read out again. */
  readonly attempt: number;
}

export interface DirectoryFacetsResult {
  /**
   * The departments on offer for the location in use, once they've arrived or while they load if an
   * earlier answer holds them; null while they load otherwise, or when they couldn't be loaded.
   */
  readonly departments: readonly DirectoryFacet[] | null;
  /** The locations on offer for the department in use, as `departments`. */
  readonly locations: readonly DirectoryFacet[] | null;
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

/** A filter as the server matches it: whatever its case, and empty for none. */
const filterKey = (value: string | undefined) => value?.toLowerCase() ?? '';

/** Which choices an answer holds: the server ignores case, so "engines" asks for the same as "Engines". */
const cacheKey = (department: string | undefined, location: string | undefined) => `${filterKey(department)}\u0000${filterKey(location)}`;

/** An answer, and the filters it was for, each as `filterKey` leaves it. */
interface LoadedFacets {
  readonly department: string;
  readonly location: string;
  readonly facets: DirectoryFacets;
}

interface FacetsState {
  /** The choices loaded, by `cacheKey`, since the last reload. */
  readonly loaded: ReadonlyMap<string, LoadedFacets>;
  /** The filters whose choices are being asked for, if any. */
  readonly loading: string | null;
  /** The last request that failed, and the reload it was made after. */
  readonly failed: { readonly key: string; readonly reloads: number; readonly error: ApiError } | null;
  readonly reloads: number;
}

type FacetsAction =
  | { readonly type: 'start'; readonly key: string }
  | { readonly type: 'loaded'; readonly key: string; readonly answer: LoadedFacets }
  | { readonly type: 'failed'; readonly key: string; readonly error: ApiError }
  | { readonly type: 'reload' };

const initialState: FacetsState = { loaded: new Map(), loading: null, failed: null, reloads: 0 };

const NO_LISTS = { departments: null, locations: null } as const;

function facetsReducer(state: FacetsState, action: FacetsAction): FacetsState {
  switch (action.type) {
    case 'start': {
      // Asking again after a reload (Try again) keeps the failure on show until the answer; asking
      // for other filters, or for these again after choosing others, starts afresh.
      const retrying = state.failed !== null && state.failed.key === action.key && state.failed.reloads !== state.reloads;
      return { ...state, loading: action.key, failed: retrying ? state.failed : null };
    }
    case 'loaded':
      return { ...state, loaded: new Map(state.loaded).set(action.key, action.answer), loading: null, failed: null };
    case 'failed':
      return { ...state, loading: null, failed: { key: action.key, reloads: state.reloads, error: action.error } };
    case 'reload':
      return { ...state, loaded: new Map(), reloads: state.reloads + 1 };
  }
}

/**
 * The lists earlier answers hold for these filters: the departments of one for the same location,
 * and the locations of one for the same department.
 */
function keptLists(loaded: ReadonlyMap<string, LoadedFacets>, department: string, location: string) {
  let departments: readonly DirectoryFacet[] | null = null;
  let locations: readonly DirectoryFacet[] | null = null;
  for (const answer of loaded.values()) {
    if (departments === null && answer.location === location) departments = answer.facets.departments;
    if (locations === null && answer.department === department) locations = answer.facets.locations;
  }
  return { departments, locations };
}

/**
 * Loads the filter choices for `filters` (normalised, as `directoryFilters` leaves them), once per
 * combination while the screen is open; a change of filters cancels the request for the last one.
 */
export function useDirectoryFacets(load: DirectoryFacetsLoader, filters: DirectoryFilters): DirectoryFacetsResult {
  const { department, location } = filters;
  const [state, dispatch] = useReducer(facetsReducer, initialState);
  const key = cacheKey(department, location);
  const facets = state.loaded.get(key)?.facets ?? null;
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
      dispatch(
        result.ok
          ? { type: 'loaded', key, answer: { department: filterKey(department), location: filterKey(location), facets: result.data } }
          : { type: 'failed', key, error: result.error },
      );
    });
    return () => controller.abort();
  }, [load, key, department, location, loaded, state.reloads]);

  const reload = useCallback(() => dispatch({ type: 'reload' }), []);

  const failed = facets === null && state.failed !== null && state.failed.key === key ? state.failed : null;
  // Once they couldn't be loaded, the pickers offer only "All" and the value chosen, as on the web.
  const lists = facets ?? (failed === null ? keptLists(state.loaded, filterKey(department), filterKey(location)) : NO_LISTS);
  return {
    departments: lists.departments,
    locations: lists.locations,
    loading: facets === null && state.loading === key,
    failure: failed === null ? null : { error: failed.error, attempt: failed.reloads },
    reload,
  };
}
