import { describe, expect, it } from 'vitest';
import { canLoadMoreItems, createListReducer, initialListState, matchesSearch, searchAnnouncement, type ListAction, type ListState } from './pagedList';

interface Row {
  readonly id: string;
  readonly label: string;
}

const reducer = createListReducer<Row>((row) => row.id);
const row = (id: string, label = id): Row => ({ id, label });
const run = (actions: ListAction<Row>[], from: ListState<Row> = initialListState<Row>()) => actions.reduce(reducer, from);
const loaded = () =>
  run([
    { type: 'start', request: 'search', query: '', requestId: 1 },
    { type: 'page', requestId: 1, page: { items: [row('a'), row('b')], nextCursor: 'c2' } },
  ]);

describe('createListReducer', () => {
  it('pages, skipping rows already listed', () => {
    const state = run(
      [
        { type: 'start', request: 'load-more', requestId: 2 },
        { type: 'page', requestId: 2, page: { items: [row('b'), row('c')], nextCursor: null } },
      ],
      loaded(),
    );
    expect(state.items.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect(canLoadMoreItems(state)).toBe(false);
  });

  it('starts a new search from scratch and ignores answers to the old one', () => {
    const searching = reducer(loaded(), { type: 'start', request: 'search', query: 'ops', requestId: 2 });
    expect(searching).toMatchObject({ query: 'ops', items: [], status: 'loading' });
    expect(reducer(searching, { type: 'page', requestId: 1, page: { items: [row('x')], nextCursor: null } })).toBe(searching);
  });

  it('keeps the rows when a refresh fails', () => {
    const failed = run(
      [
        { type: 'start', request: 'refresh', requestId: 2 },
        { type: 'failed', requestId: 2, error: { kind: 'network' } },
      ],
      loaded(),
    );
    expect(failed).toMatchObject({ status: 'error', error: { kind: 'network' } });
    expect(failed.items).toHaveLength(2);
  });

  it('applies changes the person made to a row, or removes it', () => {
    const changed = run(
      [
        { type: 'replace', item: row('a', 'Admin') },
        { type: 'remove', key: 'b' },
      ],
      loaded(),
    );
    expect(changed.items).toEqual([row('a', 'Admin')]);
  });
});

describe('matchesSearch', () => {
  it('ignores case and accents', () => {
    expect(matchesSearch('Café Crew', 'cafe')).toBe(true);
    expect(matchesSearch('Design', 'SIG')).toBe(true);
    expect(matchesSearch('Design', 'ops')).toBe(false);
    expect(matchesSearch('Anything', '')).toBe(true);
  });
});

describe('searchAnnouncement', () => {
  const noun = { one: 'group', other: 'groups' };
  const searched = (items: Row[], nextCursor: string | null, query = 'ops') =>
    run([
      { type: 'start', request: 'search', query, requestId: 1 },
      { type: 'page', requestId: 1, page: { items, nextCursor } },
    ]);

  it('says how many results a finished search found', () => {
    expect(searchAnnouncement(searched([], null), noun)).toBe('No groups match ‘ops’.');
    expect(searchAnnouncement(searched([row('a')], null), noun)).toBe('1 group matches ‘ops’.');
    expect(searchAnnouncement(searched([row('a'), row('b')], 'c2'), noun)).toBe('More than 2 groups match ‘ops’.');
  });

  it('stays quiet without a search, or while it runs', () => {
    expect(searchAnnouncement(searched([row('a')], null, ''), noun)).toBeNull();
    expect(searchAnnouncement(reducer(loaded(), { type: 'start', request: 'search', query: 'x', requestId: 9 }), noun)).toBeNull();
  });
});
