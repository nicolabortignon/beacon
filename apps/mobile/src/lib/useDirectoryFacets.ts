// The People directory's filter choices (Canopus): the departments and locations, with how many
// people each has, for the filters in use. They only offer choices, so loading or failing never
// holds up the list: the pickers keep what they had, and always show the value chosen.

import type { DirectoryFacets, DirectoryFilters } from '@beacon/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiResult } from './api';

export type DirectoryFacetsLoader = (filters: DirectoryFilters, signal: AbortSignal) => Promise<ApiResult<DirectoryFacets>>;

export interface DirectoryFacetsResult {
  /** The latest choices loaded: for the filters in use once they arrive, the previous ones until then. Null before any. */
  readonly facets: DirectoryFacets | null;
  /** Forgets the choices loaded so far and asks again, as pulling the list to refresh does. */
  readonly reload: () => void;
}

/** Which choices an answer holds: the server ignores case, so "engines" asks for the same as "Engines". */
const cacheKey = (department: string | undefined, location: string | undefined) =>
  `${department?.toLowerCase() ?? ''}\u0000${location?.toLowerCase() ?? ''}`;

/**
 * Loads the filter choices for `filters` (normalised, as `directoryFilters` leaves them), once per
 * combination while the screen is open; a change of filters cancels the request for the last one.
 */
export function useDirectoryFacets(load: DirectoryFacetsLoader, filters: DirectoryFilters): DirectoryFacetsResult {
  const { department, location } = filters;
  const [facets, setFacets] = useState<DirectoryFacets | null>(null);
  const [reloads, setReloads] = useState(0);
  const cache = useRef(new Map<string, DirectoryFacets>());

  useEffect(() => {
    const key = cacheKey(department, location);
    const cached = cache.current.get(key);
    if (cached !== undefined) {
      setFacets(cached);
      return;
    }
    const controller = new AbortController();
    const filtersInUse: DirectoryFilters = {
      ...(department !== undefined ? { department } : {}),
      ...(location !== undefined ? { location } : {}),
    };
    void load(filtersInUse, controller.signal).then((result) => {
      if (controller.signal.aborted || !result.ok) return;
      cache.current.set(key, result.data);
      setFacets(result.data);
    });
    return () => controller.abort();
  }, [load, department, location, reloads]);

  const reload = useCallback(() => {
    cache.current.clear();
    setReloads((count) => count + 1);
  }, []);

  return { facets, reload };
}
