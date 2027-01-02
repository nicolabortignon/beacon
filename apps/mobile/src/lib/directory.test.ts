import type { UserSummary } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import {
  canLoadMore,
  directoryReducer,
  initialDirectoryState,
  normalizeQuery,
  searchAnnouncement,
  type DirectoryAction,
  type DirectoryState,
} from './directory';

const person = (id: string, displayName = `Person ${id}`): UserSummary => ({ id, displayName, jobTitle: null, department: null, photo: null });
const run = (actions: DirectoryAction[], from: DirectoryState = initialDirectoryState) => actions.reduce(directoryReducer, from);

/** First page of everyone loaded, with more to come. */
const firstPage = () =>
  run([
    { type: 'start', request: 'search', query: '', requestId: 1 },
    { type: 'page', requestId: 1, page: { items: [person('a'), person('b')], nextCursor: 'c2' } },
  ]);

describe('directoryReducer', () => {
  it('loads the first page of a search', () => {
    const state = firstPage();
    expect(state).toMatchObject({ status: 'done', nextCursor: 'c2' });
    expect(state.items.map((p) => p.id)).toEqual(['a', 'b']);
    expect(canLoadMore(state)).toBe(true);
  });

  it('appends the next page, skipping people already listed', () => {
    const state = run(
      [
        { type: 'start', request: 'load-more', requestId: 2 },
        { type: 'page', requestId: 2, page: { items: [person('b'), person('c')], nextCursor: null } },
      ],
      firstPage(),
    );
    expect(state.items.map((p) => p.id)).toEqual(['a', 'b', 'c']);
    expect(canLoadMore(state)).toBe(false);
  });

  it('starts a new search from scratch', () => {
    const state = directoryReducer(firstPage(), { type: 'start', request: 'search', query: 'ada', requestId: 2 });
    expect(state).toMatchObject({ query: 'ada', items: [], nextCursor: null, status: 'loading', request: 'search' });
  });

  it('ignores answers to earlier requests, such as a slow search for an older query', () => {
    const typing = run([
      { type: 'start', request: 'search', query: 'a', requestId: 1 },
      { type: 'start', request: 'search', query: 'ada', requestId: 2 },
    ]);
    const stale = directoryReducer(typing, { type: 'page', requestId: 1, page: { items: [person('x')], nextCursor: null } });
    expect(stale).toBe(typing);
    expect(directoryReducer(typing, { type: 'failed', requestId: 1, error: { kind: 'network' } })).toBe(typing);
  });

  it('does not ask for more while loading or at the end', () => {
    const loadingMore = directoryReducer(firstPage(), { type: 'start', request: 'load-more', requestId: 2 });
    expect(directoryReducer(loadingMore, { type: 'start', request: 'load-more', requestId: 3 })).toBe(loadingMore);
    const end = run([{ type: 'page', requestId: 2, page: { items: [], nextCursor: null } }], loadingMore);
    expect(directoryReducer(end, { type: 'start', request: 'load-more', requestId: 4 })).toBe(end);
  });

  it('keeps the list when a refresh or the next page fails, and can retry the next page', () => {
    const failed = run(
      [
        { type: 'start', request: 'load-more', requestId: 2 },
        { type: 'failed', requestId: 2, error: { kind: 'timeout' } },
      ],
      firstPage(),
    );
    expect(failed).toMatchObject({ status: 'error', request: 'load-more', error: { kind: 'timeout' } });
    expect(failed.items).toHaveLength(2);
    expect(directoryReducer(failed, { type: 'start', request: 'load-more', requestId: 3 })).toMatchObject({ status: 'loading' });
  });

  it('replaces the list on refresh', () => {
    const state = run(
      [
        { type: 'start', request: 'refresh', requestId: 2 },
        { type: 'page', requestId: 2, page: { items: [person('z')], nextCursor: null } },
      ],
      firstPage(),
    );
    expect(state.items.map((p) => p.id)).toEqual(['z']);
  });
});

describe('normalizeQuery', () => {
  it('trims and collapses spaces', () => {
    expect(normalizeQuery('  ada   love ')).toBe('ada love');
  });
});

describe('searchAnnouncement', () => {
  const searched = (query: string, count: number, nextCursor: string | null) =>
    run([
      { type: 'start', request: 'search', query, requestId: 1 },
      { type: 'page', requestId: 1, page: { items: Array.from({ length: count }, (_, i) => person(String(i))), nextCursor } },
    ]);

  it('says how many people match a search', () => {
    expect(searchAnnouncement(searched('ada', 0, null))).toBe('No one matches ‘ada’.');
    expect(searchAnnouncement(searched('ada', 1, null))).toBe('1 person matches ‘ada’.');
    expect(searchAnnouncement(searched('design', 3, null))).toBe('3 people match ‘design’.');
    expect(searchAnnouncement(searched('a', 25, 'c2'))).toBe('More than 25 people match ‘a’.');
  });

  it('stays quiet for the full list and while loading', () => {
    expect(searchAnnouncement(firstPage())).toBeNull();
    expect(searchAnnouncement(directoryReducer(firstPage(), { type: 'start', request: 'search', query: 'x', requestId: 2 }))).toBeNull();
  });
});
