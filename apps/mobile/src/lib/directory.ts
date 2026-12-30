// The People directory's list state, without React: searches, pages, refreshes and stale answers.
// Pure, so it can be unit-tested in Node.

import type { Page, UserSummary } from '@beacon/core';
import type { ApiError } from './api';

/** Search text changes wait this long before a request, so typing doesn't send one per letter. */
export const SEARCH_DEBOUNCE_MS = 300;

export type DirectoryRequest = 'search' | 'refresh' | 'load-more';

export interface DirectoryState {
  /** The search the items belong to (normalised; empty lists everyone). */
  readonly query: string;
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
  | { readonly type: 'start'; readonly request: DirectoryRequest; readonly requestId: number; readonly query?: string }
  | { readonly type: 'page'; readonly requestId: number; readonly page: Page<UserSummary> }
  | { readonly type: 'failed'; readonly requestId: number; readonly error: ApiError };

export const initialDirectoryState: DirectoryState = {
  query: '',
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
          // A new search starts again from the first page.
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

/** Read out when a search finishes, so screen reader users know the results changed. */
export function searchAnnouncement(state: DirectoryState): string | null {
  if (state.query === '' || state.request !== 'search' || state.status !== 'done') return null;
  const count = state.items.length;
  if (count === 0) return `No one matches ‘${state.query}’.`;
  if (state.nextCursor !== null) return `More than ${count} people match ‘${state.query}’.`;
  return count === 1 ? `1 person matches ‘${state.query}’.` : `${count} people match ‘${state.query}’.`;
}
