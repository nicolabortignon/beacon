// A searchable list loaded a page at a time (Discover groups, group members), without React:
// searches, refreshes, next pages, stale answers, and changes the person makes to rows (a new
// role, a removed member). Like directory.ts, but for any item with a key. Pure, so it can be
// unit-tested in Node.

import type { Page } from '@beacon/core';
import type { ApiError } from './api';

export type ListRequest = 'search' | 'refresh' | 'load-more';

export interface ListState<T> {
  /** The search the items belong to (normalised; empty lists everything). */
  readonly query: string;
  readonly items: readonly T[];
  readonly nextCursor: string | null;
  readonly request: ListRequest;
  readonly status: 'loading' | 'done' | 'error';
  readonly error: ApiError | null;
  readonly requestId: number;
}

export type ListAction<T> =
  | { readonly type: 'start'; readonly request: ListRequest; readonly requestId: number; readonly query?: string }
  | { readonly type: 'page'; readonly requestId: number; readonly page: Page<T> }
  | { readonly type: 'failed'; readonly requestId: number; readonly error: ApiError }
  | { readonly type: 'replace'; readonly item: T }
  | { readonly type: 'remove'; readonly key: string };

export function initialListState<T>(): ListState<T> {
  return { query: '', items: [], nextCursor: null, request: 'search', status: 'loading', error: null, requestId: 0 };
}

export function createListReducer<T>(keyOf: (item: T) => string) {
  return function listReducer(state: ListState<T>, action: ListAction<T>): ListState<T> {
    switch (action.type) {
      case 'start':
        switch (action.request) {
          case 'search':
            return { ...initialListState<T>(), query: action.query ?? state.query, requestId: action.requestId };
          case 'refresh':
            return { ...state, request: 'refresh', status: 'loading', error: null, requestId: action.requestId };
          case 'load-more':
            if (!canLoadMoreItems(state) && !(state.status === 'error' && state.request === 'load-more')) return state;
            return { ...state, request: 'load-more', status: 'loading', error: null, requestId: action.requestId };
        }
        break;
      case 'page': {
        if (action.requestId !== state.requestId) return state;
        let items: readonly T[] = action.page.items;
        if (state.request === 'load-more') {
          // Pages can shift when rows are added meanwhile: skip what's already listed.
          const listed = new Set(state.items.map(keyOf));
          items = [...state.items, ...action.page.items.filter((item) => !listed.has(keyOf(item)))];
        }
        return { ...state, items, nextCursor: action.page.nextCursor, status: 'done', error: null };
      }
      case 'failed':
        return action.requestId === state.requestId ? { ...state, status: 'error', error: action.error } : state;
      case 'replace': {
        const key = keyOf(action.item);
        return { ...state, items: state.items.map((item) => (keyOf(item) === key ? action.item : item)) };
      }
      case 'remove':
        return { ...state, items: state.items.filter((item) => keyOf(item) !== action.key) };
    }
    return state;
  };
}

export function canLoadMoreItems<T>(state: ListState<T>): boolean {
  return state.status === 'done' && state.nextCursor !== null;
}

/** Case- and accent-insensitive "contains", for filtering a list that's already loaded (Your groups). */
export function matchesSearch(name: string, query: string): boolean {
  if (query === '') return true;
  const fold = (value: string) => {
    const lower = value.toLocaleLowerCase('en-GB');
    return typeof lower.normalize === 'function' ? lower.normalize('NFD').replace(/\p{M}/gu, '') : lower;
  };
  return fold(name).includes(fold(query));
}

/** Read out when a search finishes, so screen reader users know the results changed. */
export function searchAnnouncement<T>(state: ListState<T>, noun: { readonly one: string; readonly other: string }): string | null {
  if (state.query === '' || state.request !== 'search' || state.status !== 'done') return null;
  const count = state.items.length;
  if (count === 0) return `No ${noun.other} match ‘${state.query}’.`;
  if (state.nextCursor !== null) return `More than ${count} ${noun.other} match ‘${state.query}’.`;
  return count === 1 ? `1 ${noun.one} matches ‘${state.query}’.` : `${count} ${noun.other} match ‘${state.query}’.`;
}
