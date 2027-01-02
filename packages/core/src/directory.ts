/**
 * The People directory's filters on the clients (Canopus slice 2), shared by the web and the
 * mobile app: what the address, the reducer and the API carry, and how the list names them. The
 * server's own rules are on `DirectoryFilters` (accounts.ts).
 */

import type { DirectoryFilters } from './accounts';

/** The longest value a filter may have: the profile fields' own limit. */
export const DIRECTORY_FILTER_MAX = 100;

// Control characters, and the line and paragraph separators, which the server refuses in a filter
// (`validate::optional_line`).
// eslint-disable-next-line no-control-regex -- control characters are what this looks for
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** A filter's value as the server matches it, or `undefined` when it's no filter. */
function filterValue(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim() ?? '';
  // Counted in characters, as the server counts them, not UTF-16 units.
  if (trimmed === '' || [...trimmed].length > DIRECTORY_FILTER_MAX || CONTROL.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

/**
 * The filters in use, from an address, a form or a reducer: trimmed, with empty ones and those the
 * server would refuse (over 100 characters, control characters) left out, so a hand-edited
 * address never turns into an error.
 */
export function directoryFilters(input: {
  department?: string | null;
  location?: string | null;
}): DirectoryFilters {
  const department = filterValue(input.department);
  const location = filterValue(input.location);
  return {
    ...(department !== undefined ? { department } : {}),
    ...(location !== undefined ? { location } : {}),
  };
}

/** Whether any filter is in use. */
export function hasDirectoryFilters(filters: DirectoryFilters): boolean {
  return filters.department !== undefined || filters.location !== undefined;
}

/**
 * The filters in use, department first ("Engines, London"), for the list's name and what's
 * announced ("People in Engines, London"); `null` without filters.
 */
export function directoryFiltersText(filters: DirectoryFilters): string | null {
  const parts = [filters.department, filters.location].filter(
    (part): part is string => part !== undefined,
  );
  return parts.length > 0 ? parts.join(', ') : null;
}

/**
 * Whether two sets of filters ask for the same people: the server ignores case and surrounding
 * spaces, and so do its cursors, so a page of one still continues the other.
 */
export function sameDirectoryFilters(a: DirectoryFilters, b: DirectoryFilters): boolean {
  const key = (filters: DirectoryFilters) => {
    const { department, location } = directoryFilters(filters);
    return [department?.toLowerCase() ?? '', location?.toLowerCase() ?? ''].join('\u0000');
  };
  return key(a) === key(b);
}
