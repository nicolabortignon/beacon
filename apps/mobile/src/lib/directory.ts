// The People directory's list state, without React: searches, filters, pages, refreshes and stale
// answers; and what the filters' pickers offer. Pure, so it can be unit-tested in Node.

import {
  directoryFilters,
  directoryFiltersText,
  sameDirectoryFilters,
  type DirectoryFacet,
  type DirectoryFilters,
  type Page,
  type UserSummary,
} from '@beacon/core';
import type { PickerItem } from '@beacon/ui-native';
import type { ApiError } from './api';

/** Search text changes wait this long before a request, so typing doesn't send one per letter. */
export const SEARCH_DEBOUNCE_MS = 300;

export type DirectoryRequest = 'search' | 'refresh' | 'load-more';

/**
 * What the list shows: a search and the department and location filters (Canopus), normalised. A
 * page continues only the query it came from: a new one starts again from the first page.
 */
export interface DirectoryQuery extends DirectoryFilters {
  /** The search text, normalised; empty lists everyone (in the filters). */
  readonly q: string;
}

export interface DirectoryState {
  /** The query the items belong to. */
  readonly query: DirectoryQuery;
  readonly items: readonly UserSummary[];
  readonly nextCursor: string | null;
  /** The latest request, and how it went. */
  readonly request: DirectoryRequest;
  readonly status: 'loading' | 'done' | 'error';
  readonly error: ApiError | null;
  /** Only the answer to this request is used; answers to earlier ones are stale. */
  readonly requestId: number;
}

export type DirectoryAction =
  | { readonly type: 'start'; readonly request: DirectoryRequest; readonly requestId: number; readonly query?: DirectoryQuery }
  | { readonly type: 'page'; readonly requestId: number; readonly page: Page<UserSummary> }
  | { readonly type: 'failed'; readonly requestId: number; readonly error: ApiError };

export const initialDirectoryState: DirectoryState = {
  query: { q: '' },
  items: [],
  nextCursor: null,
  request: 'search',
  status: 'loading',
  error: null,
  requestId: 0,
};

export function directoryReducer(state: DirectoryState, action: DirectoryAction): DirectoryState {
  switch (action.type) {
    case 'start':
      switch (action.request) {
        case 'search':
          // A new search, or new filters, start again from the first page.
          return { ...initialDirectoryState, query: action.query ?? state.query, requestId: action.requestId };
        case 'refresh':
          return { ...state, request: 'refresh', status: 'loading', error: null, requestId: action.requestId };
        case 'load-more':
          if (!canLoadMore(state) && !(state.status === 'error' && state.request === 'load-more')) return state;
          return { ...state, request: 'load-more', status: 'loading', error: null, requestId: action.requestId };
      }
      break;
    case 'page': {
      if (action.requestId !== state.requestId) return state;
      const items = state.request === 'load-more' ? appendNew(state.items, action.page.items) : action.page.items;
      return { ...state, items, nextCursor: action.page.nextCursor, status: 'done', error: null };
    }
    case 'failed':
      // The list stays as it was, so a failed refresh or next page doesn't empty it.
      return action.requestId === state.requestId ? { ...state, status: 'error', error: action.error } : state;
  }
  return state;
}

/** True when the list can ask for its next page. */
export function canLoadMore(state: DirectoryState): boolean {
  return state.status === 'done' && state.nextCursor !== null;
}

/** Adds a page, skipping people already listed: pages can shift when someone joins meanwhile. */
function appendNew(existing: readonly UserSummary[], incoming: readonly UserSummary[]): UserSummary[] {
  const listed = new Set(existing.map((person) => person.id));
  return [...existing, ...incoming.filter((person) => !listed.has(person.id))];
}

/** Trims and collapses spaces, so "  ada   l " and "ada l" are the same search. */
export function normalizeQuery(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

/** The query for a search text and filters: the text normalised, the filters as the server takes them. */
export function directoryQuery(text: string, filters: DirectoryFilters): DirectoryQuery {
  return { q: normalizeQuery(text), ...directoryFilters(filters) };
}

export type DirectoryFilterKind = 'department' | 'location';

/**
 * The filters with one of them chosen, or cleared with null. The same object when the server would
 * see no change (case and spaces aside), so React keeps its state and no new search starts.
 */
export function withDirectoryFilter(filters: DirectoryFilters, kind: DirectoryFilterKind, value: string | null): DirectoryFilters {
  const next = directoryFilters({ ...filters, [kind]: value });
  return sameDirectoryFilters(filters, next) ? filters : next;
}

/** How long to wait before asking for `next` after `current`: only a typed search waits. */
export function searchDelay(current: DirectoryQuery, next: DirectoryQuery): number {
  return next.q === '' || next.q === current.q ? 0 : SEARCH_DEBOUNCE_MS;
}

/** The filters in the directory's route parameters (`/people?department=Engines`), as a profile links them. */
export function directoryFiltersFromParams(params: {
  readonly department?: string | readonly string[];
  readonly location?: string | readonly string[];
}): DirectoryFilters {
  const first = (value: string | readonly string[] | undefined) => (typeof value === 'string' ? value : value?.[0]);
  return directoryFilters({ department: first(params.department), location: first(params.location) });
}

/** Where a profile's department or location leads: the directory, filtered by it. */
export function directoryHref(filters: DirectoryFilters): { pathname: '/people'; params: { department?: string; location?: string } } {
  return { pathname: '/people', params: { ...directoryFilters(filters) } };
}

const count = (n: number) => n.toLocaleString('en-GB');

/** Read out when a search or a change of filters finishes, so screen reader users know the results changed. */
export function searchAnnouncement(state: DirectoryState): string | null {
  if (state.request !== 'search' || state.status !== 'done') return null;
  const { q } = state.query;
  const place = directoryFiltersText(state.query);
  if (q === '' && place === null) return null;
  const n = state.items.length;
  const more = state.nextCursor !== null;
  if (q === '') {
    if (n === 0) return 'No one matches these filters.';
    if (more) return `More than ${count(n)} people in ${place}.`;
    return n === 1 ? `1 person in ${place}.` : `${count(n)} people in ${place}.`;
  }
  const where = place === null ? '' : ` in ${place}`;
  if (n === 0) return `No one${where} matches ‘${q}’.`;
  if (more) return `More than ${count(n)} people${where} match ‘${q}’.`;
  return n === 1 ? `1 person${where} matches ‘${q}’.` : `${count(n)} people${where} match ‘${q}’.`;
}

/** What the empty list says, and the way forward. */
export function directoryEmptyMessage(query: DirectoryQuery): { readonly title: string; readonly detail: string } {
  const place = directoryFiltersText(query);
  if (place !== null) {
    return query.q === ''
      ? { title: 'No one matches these filters', detail: 'Choose another department or location, or clear the filters.' }
      : { title: `No one in ${place} matches ‘${query.q}’`, detail: 'Check the spelling, or clear the filters.' };
  }
  return query.q === ''
    ? { title: 'No one here yet', detail: 'People appear here once they join.' }
    : { title: `No one matches ‘${query.q}’`, detail: 'Check the spelling, or search by job title or department.' };
}

/** The picker key of "All departments" and "All locations": no facet value is empty. */
export const ALL_FILTER_KEY = '';

const FILTER_NAMES: Record<DirectoryFilterKind, { readonly label: string; readonly all: string }> = {
  department: { label: 'Department', all: 'All departments' },
  location: { label: 'Location', all: 'All locations' },
};

export interface FilterPicker {
  readonly label: string;
  readonly items: PickerItem<string>[];
  readonly selectedKey: string;
  /** Under the field while its values load: the kit's Picker has no loading state. */
  readonly description?: string;
}

/**
 * A filter's picker: "All departments" first (the field says "All"), then the facet values with how
 * many people each has. The chosen value is always there, in the facets' spelling when it's listed,
 * and otherwise on its own (while the facets load, when they fail, or past the 500 listed). While
 * `loading` with no values yet, it says "Loading choices…".
 */
export function filterPicker(
  kind: DirectoryFilterKind,
  facets: readonly DirectoryFacet[] | null,
  selected: string | undefined,
  loading = false,
): FilterPicker {
  const picker = filterPickerChoices(kind, facets, selected);
  return loading && facets === null ? { ...picker, description: 'Loading choices…' } : picker;
}

function filterPickerChoices(kind: DirectoryFilterKind, facets: readonly DirectoryFacet[] | null, selected: string | undefined): FilterPicker {
  const { label, all } = FILTER_NAMES[kind];
  const options = (facets ?? []).map(
    (facet): PickerItem<string> => ({ id: facet.value, label: facet.value, description: facet.count === 1 ? '1 person' : `${count(facet.count)} people` }),
  );
  const items: PickerItem<string>[] = [{ id: ALL_FILTER_KEY, label: all, shortLabel: 'All' }];
  if (selected === undefined || selected === '') return { label, items: [...items, ...options], selectedKey: ALL_FILTER_KEY };
  const listed = options.find((option) => option.id.toLowerCase() === selected.toLowerCase());
  if (listed !== undefined) return { label, items: [...items, ...options], selectedKey: listed.id };
  return { label, items: [...items, { id: selected, label: selected }, ...options], selectedKey: selected };
}
