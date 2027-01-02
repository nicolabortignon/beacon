import type { CommentResult, GroupResult, PersonResult, PostResult, SearchResults } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import type { ApiError } from './api';
import {
  canLoadMore,
  highlightPieces,
  initialSearchState,
  noResultsMessage,
  resultAccessibilityLabel,
  resultRoute,
  resultTitle,
  searchAnnouncement,
  searchErrorMessage,
  searchReducer,
  searchRows,
  searchSubmission,
  searchView,
  writtenMeta,
  type SearchAction,
  type SearchState,
} from './search';

const NOW = Date.parse('2027-01-01T12:00:00Z');
const plain = (text: string) => ({ text, highlights: [] });
const ada = { id: 'u1', displayName: 'Ada Lovelace', jobTitle: 'Engineer', department: 'Research', photo: null };
const engines = { id: 'g1', name: 'Engines', privacy: 'closed' as const };

const person = (id: string): PersonResult => ({ type: 'person', person: { ...ada, id }, name: plain('Ada Lovelace') });
const group = (id: string): GroupResult => ({
  type: 'group',
  group: {
    ...engines,
    id,
    posting: 'members',
    isCompany: false,
    archivedAt: null,
    memberCount: 12,
    lastPostAt: null,
    viewerRole: null,
    viewerCanPost: false,
  },
  name: plain('Engines'),
  description: plain('Where engines are built'),
});
const post = (id: string): PostResult => ({
  type: 'post',
  post: { id, group: engines, author: ada, createdAt: '2027-01-01T10:00:00Z', editedAt: null },
  snippet: plain('The launch plan'),
});
const comment = (id: string, parentId: string | null = null): CommentResult => ({
  type: 'comment',
  comment: { id, postId: 'p1', parentId, group: engines, author: ada, createdAt: '2027-01-01T11:59:00Z', editedAt: '2027-01-01T11:59:30Z' },
  snippet: plain('Launch day'),
});

function page(extra: Partial<SearchResults> = {}): SearchResults {
  return { items: [], nextCursor: null, topPeople: [], topGroups: [], morePeople: false, moreGroups: false, hashtags: [], ...extra };
}

function run(actions: readonly SearchAction[], from: SearchState = initialSearchState): SearchState {
  return actions.reduce(searchReducer, from);
}

const network: ApiError = { kind: 'network' };

describe('searchReducer', () => {
  it('starts idle, then loads and shows a submitted search', () => {
    expect(initialSearchState.status).toBe('idle');
    const loading = run([{ type: 'start', request: 'search', requestId: 1, query: '  launch  ', searchType: 'all' }]);
    expect(loading).toMatchObject({ status: 'loading', query: 'launch', type: 'all', items: [] });
    const done = searchReducer(loading, {
      type: 'page',
      requestId: 1,
      page: page({ items: [post('p1')], topPeople: [person('u1')], morePeople: true, nextCursor: 'c1' }),
    });
    expect(done).toMatchObject({ status: 'done', items: [post('p1')], topPeople: [person('u1')], morePeople: true, nextCursor: 'c1' });
    expect(canLoadMore(done)).toBe(true);
  });

  it('ignores answers to earlier requests', () => {
    const state = run([
      { type: 'start', request: 'search', requestId: 1, query: 'a' },
      { type: 'start', request: 'search', requestId: 2, query: 'ab' },
      { type: 'page', requestId: 1, page: page({ items: [post('old')] }) },
      { type: 'failed', requestId: 1, error: network },
    ]);
    expect(state).toMatchObject({ status: 'loading', query: 'ab', items: [] });
  });

  it('appends next pages without repeating results, keeping the top people and groups', () => {
    const state = run([
      { type: 'start', request: 'search', requestId: 1, query: 'launch' },
      { type: 'page', requestId: 1, page: page({ items: [post('p1'), comment('c1')], topGroups: [group('g1')], nextCursor: 'c1' }) },
      { type: 'start', request: 'load-more', requestId: 2 },
      { type: 'page', requestId: 2, page: page({ items: [comment('c1'), post('p2')], nextCursor: null }) },
    ]);
    expect(state.items).toEqual([post('p1'), comment('c1'), post('p2')]);
    expect(state.topGroups).toEqual([group('g1')]);
    expect(canLoadMore(state)).toBe(false);
  });

  it('switching the type starts again from the first page', () => {
    const state = run([
      { type: 'start', request: 'search', requestId: 1, query: 'launch', searchType: 'all' },
      { type: 'page', requestId: 1, page: page({ items: [post('p1')], topPeople: [person('u1')], nextCursor: 'c1' }) },
      { type: 'start', request: 'search', requestId: 2, searchType: 'people' },
    ]);
    expect(state).toMatchObject({ status: 'loading', query: 'launch', type: 'people', items: [], topPeople: [], nextCursor: null });
  });

  it('keeps the results when the next page fails, and can try it again', () => {
    const failed = run([
      { type: 'start', request: 'search', requestId: 1, query: 'launch' },
      { type: 'page', requestId: 1, page: page({ items: [post('p1')], nextCursor: 'c1' }) },
      { type: 'start', request: 'load-more', requestId: 2 },
      { type: 'failed', requestId: 2, error: network },
    ]);
    expect(failed).toMatchObject({ status: 'error', request: 'load-more', items: [post('p1')], error: network });
    expect(searchReducer(failed, { type: 'start', request: 'load-more', requestId: 3 })).toMatchObject({ status: 'loading', requestId: 3 });
  });

  it('asks for no next page while one is loading or none is left', () => {
    const loading = run([{ type: 'start', request: 'search', requestId: 1, query: 'x' }]);
    expect(searchReducer(loading, { type: 'start', request: 'load-more', requestId: 2 })).toBe(loading);
  });

  it('clears back to idle, keeping the chosen type', () => {
    const state = run([
      { type: 'start', request: 'search', requestId: 1, query: 'x', searchType: 'groups' },
      { type: 'page', requestId: 1, page: page({ items: [group('g1')] }) },
      { type: 'clear' },
    ]);
    expect(state).toMatchObject({ status: 'idle', query: '', type: 'groups', items: [] });
  });
});

describe('searchRows', () => {
  it('shows the best people and groups first for all, with See all when there are more', () => {
    const state = run([
      { type: 'start', request: 'search', requestId: 1, query: 'x', searchType: 'all' },
      {
        type: 'page',
        requestId: 1,
        page: page({ items: [post('p1'), comment('c1')], topPeople: [person('u1')], topGroups: [group('g1')], morePeople: true }),
      },
    ]);
    expect(searchRows(state).map((row) => row.key)).toEqual([
      'header:people',
      'person:u1',
      'see-all:people',
      'header:groups',
      'group:g1',
      'header:content',
      'post:p1',
      'comment:c1',
    ]);
    expect(searchRows(state).find((row) => row.kind === 'see-all')).toMatchObject({ type: 'people', label: 'See all people' });
  });

  it('needs no headings for posts and comments alone, or for one type', () => {
    const all = run([
      { type: 'start', request: 'search', requestId: 1, query: 'x', searchType: 'all' },
      { type: 'page', requestId: 1, page: page({ items: [post('p1')] }) },
    ]);
    expect(searchRows(all).map((row) => row.kind)).toEqual(['result']);
    const people = run([
      { type: 'start', request: 'search', requestId: 1, query: 'x', searchType: 'people' },
      { type: 'page', requestId: 1, page: page({ items: [person('u1'), person('u2')] }) },
    ]);
    expect(searchRows(people).map((row) => row.key)).toEqual(['person:u1', 'person:u2']);
  });
});

describe('results', () => {
  it('lead to their person, group or post; comments to their post', () => {
    expect(resultRoute(person('u1'))).toEqual({ pathname: '/people/[id]', params: { id: 'u1' } });
    expect(resultRoute(group('g1'))).toEqual({ pathname: '/groups/[id]', params: { id: 'g1' } });
    expect(resultRoute(post('p9'))).toEqual({ pathname: '/posts/[id]', params: { id: 'p9' } });
    expect(resultRoute(comment('c1', 'c0'))).toEqual({ pathname: '/posts/[id]', params: { id: 'p1' } });
  });

  it('are read out as one sentence each', () => {
    expect(resultAccessibilityLabel(person('u1'), NOW)).toBe('Ada Lovelace, Engineer · Research');
    expect(resultAccessibilityLabel(group('g1'), NOW)).toBe('Engines, closed group, 12 members: Where engines are built');
    expect(resultAccessibilityLabel(post('p1'), NOW)).toBe('Post by Ada Lovelace in Engines, 2 hours ago: The launch plan');
    expect(resultAccessibilityLabel(comment('c1'), NOW)).toBe('Comment by Ada Lovelace on a post in Engines, just now, edited: Launch day');
    expect(resultAccessibilityLabel(comment('c2', 'c1'), NOW)).toMatch(/^Reply by Ada Lovelace/);
  });

  it('have a title and metadata line', () => {
    expect(resultTitle(comment('c1'))).toBe('Ada Lovelace commented');
    expect(resultTitle(comment('c2', 'c1'))).toBe('Ada Lovelace replied');
    expect(writtenMeta('Engines', '2027-01-01T10:00:00Z', null, NOW)).toBe('Engines · 2 hours ago');
    expect(writtenMeta('Engines', 'not a time', '2027-01-01T11:00:00Z', NOW)).toBe('Engines · edited');
  });
});

describe('highlightPieces', () => {
  it('splits a snippet into keyed plain and marked pieces, by UTF-16 code units', () => {
    expect(highlightPieces({ text: '🚀 Big launch', highlights: [{ start: 7, end: 13 }] })).toEqual([
      { key: '0', text: '🚀 Big ', highlighted: false },
      { key: '1', text: 'launch', highlighted: true },
    ]);
  });
});

describe('announcements and messages', () => {
  const done = (results: Partial<SearchResults>, searchType: SearchState['type'] = 'all') =>
    run([
      { type: 'start', request: 'search', requestId: 1, query: 'launch', searchType },
      { type: 'page', requestId: 1, page: page(results) },
    ]);

  it('say how many results a search found', () => {
    expect(searchAnnouncement(done({}))).toBe('No results for ‘launch’.');
    expect(searchAnnouncement(done({ items: [post('p1')] }))).toBe('1 result for ‘launch’.');
    expect(searchAnnouncement(done({ items: [post('p1')], topPeople: [person('u1')] }))).toBe('2 results for ‘launch’.');
    expect(searchAnnouncement(done({ items: [post('p1')], nextCursor: 'c' }))).toBe('More than 1 results for ‘launch’.');
    expect(searchAnnouncement(done({ topGroups: [group('g1')], moreGroups: true }))).toBe('More than 1 results for ‘launch’.');
    expect(searchAnnouncement(initialSearchState)).toBeNull();
  });

  it('say nothing about next pages', () => {
    const more = searchReducer(done({ items: [post('p1')], nextCursor: 'c' }), { type: 'start', request: 'load-more', requestId: 2 });
    expect(searchAnnouncement(searchReducer(more, { type: 'page', requestId: 2, page: page({ items: [post('p2')] }) }))).toBeNull();
  });

  it('explain empty results by type and hashtags', () => {
    expect(noResultsMessage({ query: 'x', type: 'people', hashtags: [] }).detail).toMatch(/job title/);
    expect(noResultsMessage({ query: 'x', type: 'all', hashtags: [] }).detail).toMatch(/quoted phrase/);
    expect(noResultsMessage({ query: '#x', type: 'comments', hashtags: ['x'] }).detail).toMatch(/Hashtags find posts/);
    expect(noResultsMessage({ query: '#x', type: 'posts', hashtags: ['x'] }).title).toBe('No results for ‘#x’');
  });

  it('use the server’s words for a refused query', () => {
    const refused: ApiError = {
      kind: 'http',
      status: 422,
      code: 'validation_failed',
      title: null,
      detail: null,
      fieldErrors: [{ field: 'q', message: 'Search for at most 5 hashtags at once.' }],
      retryAfterSeconds: null,
    };
    expect(searchErrorMessage(refused)).toEqual({ title: 'This search can’t be run', detail: 'Search for at most 5 hashtags at once.' });
    expect(searchErrorMessage({ ...refused, status: 429, code: 'rate_limited', fieldErrors: [], retryAfterSeconds: 12 })).toEqual({
      title: 'Too many searches',
      detail: 'Try again in 12 seconds.',
    });
    expect(searchErrorMessage({ ...refused, status: 503, code: 'busy', fieldErrors: [], detail: 'The search took too long. Try more specific words.' }).detail).toBe(
      'The search took too long. Try more specific words.',
    );
    expect(searchErrorMessage(network).title).toBe("Can't reach the server");
  });
});

describe('searchSubmission', () => {
  it('searches what was typed, as the server will read it', () => {
    expect(searchSubmission('  launch\tplan ')).toEqual({ kind: 'search', query: 'launch plan' });
    expect(searchSubmission('🚀'.repeat(200))).toEqual({ kind: 'search', query: '🚀'.repeat(200) });
  });

  it('explains a query over 200 characters, as the web does, instead of sending it', () => {
    expect(searchSubmission('a'.repeat(201))).toEqual({ kind: 'invalid', message: 'Use at most 200 characters.' });
  });

  it('does nothing with an empty field', () => {
    expect(searchSubmission('')).toEqual({ kind: 'empty' });
    expect(searchSubmission(' \n ')).toEqual({ kind: 'empty' });
  });
});

describe('searchView', () => {
  it('follows a search from idle through loading to results, no results or an error', () => {
    expect(searchView(initialSearchState, '')).toBe('idle');
    expect(searchView(initialSearchState, 'lau')).toBe('suggestions');
    const loading = run([{ type: 'start', request: 'search', requestId: 1, query: 'launch' }]);
    expect(searchView(loading, ' launch ')).toBe('searching');
    expect(searchView(searchReducer(loading, { type: 'page', requestId: 1, page: page({ items: [post('p1')] }) }), 'launch')).toBe('results');
    expect(searchView(searchReducer(loading, { type: 'page', requestId: 1, page: page() }), 'launch')).toBe('no-results');
    expect(searchView(searchReducer(loading, { type: 'failed', requestId: 1, error: network }), 'launch')).toBe('failed');
  });

  it('keeps the results while more load or when more fail, and suggests once the text changes', () => {
    const shown = run([
      { type: 'start', request: 'search', requestId: 1, query: 'launch' },
      { type: 'page', requestId: 1, page: page({ items: [post('p1')], nextCursor: 'c' }) },
      { type: 'start', request: 'load-more', requestId: 2 },
    ]);
    expect(searchView(shown, 'launch')).toBe('results');
    expect(searchView(searchReducer(shown, { type: 'failed', requestId: 2, error: network }), 'launch')).toBe('results');
    expect(searchView(shown, 'launch plan')).toBe('suggestions');
  });
});
