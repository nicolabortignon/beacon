import type { UserSummary } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import {
  ALL_FILTER_KEY,
  SEARCH_DEBOUNCE_MS,
  canLoadMore,
  directoryEmptyMessage,
  directoryFiltersFromParams,
  directoryHref,
  directoryQuery,
  directoryReducer,
  filterPicker,
  initialDirectoryState,
  normalizeQuery,
  searchAnnouncement,
  searchDelay,
  withDirectoryFilter,
  type DirectoryAction,
  type DirectoryQuery,
  type DirectoryState,
} from './directory';

const person = (id: string, displayName = `Person ${id}`): UserSummary => ({ id, displayName, jobTitle: null, department: null, photo: null });
const run = (actions: DirectoryAction[], from: DirectoryState = initialDirectoryState) => actions.reduce(directoryReducer, from);

const everyone: DirectoryQuery = { q: '' };
const query = (q: string, filters: { department?: string; location?: string } = {}): DirectoryQuery => ({ q, ...filters });

/** First page of everyone loaded, with more to come. */
const firstPage = () =>
  run([
    { type: 'start', request: 'search', query: everyone, requestId: 1 },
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
    const state = directoryReducer(firstPage(), { type: 'start', request: 'search', query: query('ada'), requestId: 2 });
    expect(state).toMatchObject({ query: { q: 'ada' }, items: [], nextCursor: null, status: 'loading', request: 'search' });
  });

  it('starts again from the first page when a filter changes, keeping the search', () => {
    const searched = run([
      { type: 'start', request: 'search', query: query('ada'), requestId: 1 },
      { type: 'page', requestId: 1, page: { items: [person('a')], nextCursor: 'c2' } },
    ]);
    const filtered = directoryReducer(searched, { type: 'start', request: 'search', query: query('ada', { department: 'Engines' }), requestId: 2 });
    expect(filtered).toMatchObject({ query: { q: 'ada', department: 'Engines' }, items: [], nextCursor: null, status: 'loading' });
    expect(canLoadMore(filtered)).toBe(false);
  });

  it('ignores a page for the filters shown before', () => {
    const changed = run([
      { type: 'start', request: 'search', query: query('', { location: 'London' }), requestId: 1 },
      { type: 'start', request: 'search', query: query('', { location: 'Paris' }), requestId: 2 },
    ]);
    expect(directoryReducer(changed, { type: 'page', requestId: 1, page: { items: [person('l')], nextCursor: 'c2' } })).toBe(changed);
    const answered = directoryReducer(changed, { type: 'page', requestId: 2, page: { items: [person('p')], nextCursor: null } });
    expect(answered).toMatchObject({ query: { location: 'Paris' }, status: 'done' });
    expect(answered.items.map((p) => p.id)).toEqual(['p']);
  });

  it('ignores answers to earlier requests, such as a slow search for an older query', () => {
    const typing = run([
      { type: 'start', request: 'search', query: query('a'), requestId: 1 },
      { type: 'start', request: 'search', query: query('ada'), requestId: 2 },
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
  const searched = (search: string | DirectoryQuery, count: number, nextCursor: string | null) =>
    run([
      { type: 'start', request: 'search', query: typeof search === 'string' ? query(search) : search, requestId: 1 },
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
    expect(searchAnnouncement(directoryReducer(firstPage(), { type: 'start', request: 'search', query: query('x'), requestId: 2 }))).toBeNull();
  });

  it('names the filters', () => {
    const both = { department: 'Engines', location: 'London' };
    expect(searchAnnouncement(searched(query('', both), 12, null))).toBe('12 people in Engines, London.');
    expect(searchAnnouncement(searched(query('', { location: 'London' }), 1, null))).toBe('1 person in London.');
    expect(searchAnnouncement(searched(query('', { department: 'Engines' }), 25, 'c2'))).toBe('More than 25 people in Engines.');
    expect(searchAnnouncement(searched(query('', both), 0, null))).toBe('No one matches these filters.');
  });

  it('names the filters with a search', () => {
    const london = { location: 'London' };
    expect(searchAnnouncement(searched(query('ada', london), 1, null))).toBe('1 person in London matches ‘ada’.');
    expect(searchAnnouncement(searched(query('ada', london), 3, null))).toBe('3 people in London match ‘ada’.');
    expect(searchAnnouncement(searched(query('a', london), 25, 'c2'))).toBe('More than 25 people in London match ‘a’.');
    expect(searchAnnouncement(searched(query('ada', london), 0, null))).toBe('No one in London matches ‘ada’.');
  });

  it('writes counts with thousands separators', () => {
    expect(searchAnnouncement(searched(query('', { location: 'London' }), 1200, null))).toBe('1,200 people in London.');
  });
});

describe('directoryQuery', () => {
  it('normalises the search and keeps only the filters the server takes', () => {
    expect(directoryQuery('  ada   love ', { department: ' Engines ', location: '  ' })).toEqual({ q: 'ada love', department: 'Engines' });
    expect(directoryQuery('', { location: 'x'.repeat(101) })).toEqual({ q: '' });
  });
});

describe('withDirectoryFilter', () => {
  it('sets or clears one filter, keeping the other', () => {
    expect(withDirectoryFilter({ location: 'London' }, 'department', 'Engines')).toEqual({ department: 'Engines', location: 'London' });
    expect(withDirectoryFilter({ department: 'Engines', location: 'London' }, 'location', null)).toEqual({ department: 'Engines' });
  });

  it('keeps the same filters when nothing the server sees changes, so no new search starts', () => {
    const filters = { department: 'Engines' };
    expect(withDirectoryFilter(filters, 'department', ' engines ')).toBe(filters);
    expect(withDirectoryFilter(filters, 'location', '')).toBe(filters);
  });
});

describe('searchDelay', () => {
  it('waits while the search text is typed, but not for filters or a cleared field', () => {
    expect(searchDelay(query('ad'), query('ada'))).toBe(SEARCH_DEBOUNCE_MS);
    expect(searchDelay(query('ada'), query('ada', { location: 'London' }))).toBe(0);
    expect(searchDelay(query('ada'), query(''))).toBe(0);
  });
});

describe('directoryFiltersFromParams', () => {
  it('reads the filters from the route, the first value of each', () => {
    expect(directoryFiltersFromParams({ department: ' Engines ', location: ['London', 'Paris'] })).toEqual({ department: 'Engines', location: 'London' });
    expect(directoryFiltersFromParams({})).toEqual({});
    expect(directoryFiltersFromParams({ department: '', location: 'Lon\u0000don' })).toEqual({});
  });
});

describe('directoryHref', () => {
  it('opens the directory filtered by a department or a location', () => {
    expect(directoryHref({ department: 'Engines' })).toEqual({ pathname: '/people', params: { department: 'Engines' } });
    expect(directoryHref({ location: ' London ' })).toEqual({ pathname: '/people', params: { location: 'London' } });
  });
});

describe('directoryEmptyMessage', () => {
  it('says why the list is empty', () => {
    expect(directoryEmptyMessage(everyone)).toEqual({ title: 'No one here yet', detail: 'People appear here once they join.' });
    expect(directoryEmptyMessage(query('ada'))).toEqual({
      title: 'No one matches ‘ada’',
      detail: 'Check the spelling, or search by job title or department.',
    });
    expect(directoryEmptyMessage(query('', { department: 'Engines' }))).toEqual({
      title: 'No one matches these filters',
      detail: 'Choose another department or location, or clear the filters.',
    });
    expect(directoryEmptyMessage(query('ada', { location: 'London' }))).toEqual({
      title: 'No one in London matches ‘ada’',
      detail: 'Check the spelling, or clear the filters.',
    });
  });
});

describe('filterPicker', () => {
  const departments = [
    { value: 'Engines', count: 42 },
    { value: 'Research', count: 1 },
    { value: 'Sales', count: 1200 },
  ];

  it('offers everyone first, then each value with how many people it has', () => {
    const picker = filterPicker('department', departments, undefined);
    expect(picker.label).toBe('Department');
    expect(picker.selectedKey).toBe(ALL_FILTER_KEY);
    expect(picker.items).toEqual([
      { id: ALL_FILTER_KEY, label: 'All departments', shortLabel: 'All' },
      { id: 'Engines', label: 'Engines', description: '42 people' },
      { id: 'Research', label: 'Research', description: '1 person' },
      { id: 'Sales', label: 'Sales', description: '1,200 people' },
    ]);
    expect(filterPicker('location', [], undefined)).toMatchObject({ label: 'Location', items: [{ label: 'All locations', shortLabel: 'All' }] });
  });

  it('chooses the listed value whatever its case', () => {
    expect(filterPicker('department', departments, 'engines').selectedKey).toBe('Engines');
  });

  it('still shows a value that isn’t listed, such as before the choices arrive', () => {
    const picker = filterPicker('location', null, 'Lisbon');
    expect(picker.selectedKey).toBe('Lisbon');
    expect(picker.items).toEqual([
      { id: ALL_FILTER_KEY, label: 'All locations', shortLabel: 'All' },
      { id: 'Lisbon', label: 'Lisbon' },
    ]);
  });

  it('says its choices are loading until they arrive, with none to show meanwhile', () => {
    expect(filterPicker('location', null, 'Lisbon', true).description).toBe('Loading choices…');
    // A list kept while the others load, or nothing being asked for: nothing to say.
    expect(filterPicker('department', departments, undefined, true).description).toBeUndefined();
    expect(filterPicker('location', null, 'Lisbon').description).toBeUndefined();
  });
});
