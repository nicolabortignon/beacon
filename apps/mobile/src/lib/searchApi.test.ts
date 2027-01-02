import type { SearchResults } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import { createApiClient, type ApiFetch } from './api';
import { parseSearchResults, search, searchTypeParam, suggestsNothing, typeahead } from './searchApi';

const summary = { id: 'u1', displayName: 'Ada Lovelace', jobTitle: 'Engineer', department: null, photo: null };
const groupSummary = {
  id: 'g1',
  name: 'Engines',
  privacy: 'open',
  posting: 'members',
  isCompany: false,
  archivedAt: null,
  memberCount: 12,
  lastPostAt: null,
  viewerRole: null,
  viewerCanPost: false,
};
const groupRef = { id: 'g1', name: 'Engines', privacy: 'open' as const };
const text = (value: string) => ({ text: value, highlights: [{ start: 0, end: 3 }] });

const page: SearchResults = {
  items: [
    { type: 'post', post: { id: 'p1', group: groupRef, author: summary, createdAt: '2027-01-01T10:00:00Z', editedAt: null }, snippet: text('The launch') },
    {
      type: 'comment',
      comment: { id: 'c1', postId: 'p1', parentId: null, group: groupRef, author: summary, createdAt: '2027-01-01T11:00:00Z', editedAt: null },
      snippet: text('Launch day'),
    },
  ],
  nextCursor: 'next',
  topPeople: [{ type: 'person', person: summary, name: text('Ada Lovelace') }],
  topGroups: [{ type: 'group', group: { ...groupSummary, privacy: 'open', posting: 'members' }, name: text('Engines'), description: null }],
  morePeople: true,
  moreGroups: false,
  hashtags: [],
};

function clientAnswering(status: number, body?: unknown) {
  const fetch = vi.fn<ApiFetch>(async () => ({
    status,
    headers: { get: () => null },
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  }));
  return { fetch, api: createApiClient({ baseUrl: 'https://beacon.example.com', token: 'tok', fetch }) };
}

describe('search', () => {
  it('asks for a page with the normalised query, type, cursor and page size', async () => {
    const { fetch, api } = clientAnswering(200, page);
    const result = await search(api, { q: '  #launch  "big plan"\u0000', type: 'posts', cursor: 'c 2' });
    expect(fetch.mock.calls[0]![0]).toBe(
      'https://beacon.example.com/api/v1/search?q=%23launch%20%20%22big%20plan%22&type=posts&cursor=c%202&limit=20',
    );
    expect(result).toEqual({ ok: true, data: page });
  });

  it('leaves out the cursor on the first page', async () => {
    const { fetch, api } = clientAnswering(200, page);
    await search(api, { q: 'ada', type: 'all' });
    expect(fetch.mock.calls[0]![0]).toBe('https://beacon.example.com/api/v1/search?q=ada&type=all&limit=20');
  });

  it('passes on the server’s refusal', async () => {
    const { api } = clientAnswering(422, {
      type: 'about:blank',
      title: 'Validation failed',
      status: 422,
      code: 'validation_failed',
      errors: [{ field: 'q', message: 'Use at most 200 characters.' }],
    });
    const result = await search(api, { q: 'x', type: 'all' });
    expect(result).toMatchObject({ ok: false, error: { kind: 'http', status: 422, code: 'validation_failed' } });
  });
});

describe('typeahead', () => {
  it('asks for a few people and groups', async () => {
    const { fetch, api } = clientAnswering(200, { people: page.topPeople, groups: page.topGroups });
    const result = await typeahead(api, ' ad ');
    expect(fetch.mock.calls[0]![0]).toBe('https://beacon.example.com/api/v1/search/typeahead?q=ad&limit=5');
    expect(result).toEqual({ ok: true, data: { people: page.topPeople, groups: page.topGroups } });
  });

  it('sends nothing for an empty query or a hashtag, which suggest nothing', async () => {
    for (const q of ['', '   ', '#launch', ' #']) {
      const { fetch, api } = clientAnswering(200, { people: [], groups: [] });
      expect(await typeahead(api, q)).toEqual({ ok: true, data: { people: [], groups: [] } });
      expect(fetch).not.toHaveBeenCalled();
      expect(suggestsNothing(q)).toBe(true);
    }
    expect(suggestsNothing('a#b')).toBe(false);
  });
});

describe('parseSearchResults', () => {
  it('drops results it can’t read, or of kinds it doesn’t know, and keeps the rest', () => {
    const parsed = parseSearchResults({
      ...page,
      items: [{ type: 'chat', chat: {} }, { type: 'post', post: { id: 'p2' } }, page.items[0], 'nonsense'],
    });
    expect(parsed?.items).toEqual([page.items[0]]);
  });

  it('reads missing extras as none, but needs the items and cursor', () => {
    expect(parseSearchResults({ items: [], nextCursor: null })).toEqual({
      items: [],
      nextCursor: null,
      topPeople: [],
      topGroups: [],
      morePeople: false,
      moreGroups: false,
      hashtags: [],
    });
    expect(parseSearchResults({ nextCursor: null })).toBeUndefined();
    expect(parseSearchResults({ items: [], nextCursor: 5 })).toBeUndefined();
  });

  it('drops highlight ranges that aren’t whole numbers, and falls back to the plain name', () => {
    const parsed = parseSearchResults({
      items: [{ type: 'person', person: summary, name: { text: 'Ada', highlights: [{ start: 0, end: 1.5 }, { start: 1, end: 2 }] } }],
      nextCursor: null,
      topGroups: [{ type: 'group', group: groupSummary, name: null, description: { text: 'About', highlights: 'x' } }],
    });
    expect(parsed?.items[0]).toEqual({ type: 'person', person: summary, name: { text: 'Ada', highlights: [{ start: 1, end: 2 }] } });
    expect(parsed?.topGroups[0]).toMatchObject({ name: { text: 'Engines', highlights: [] }, description: { text: 'About', highlights: [] } });
  });

  it('reads a reply’s post and parent', () => {
    const reply = { ...page.items[1]!, comment: { ...(page.items[1] as { comment: object }).comment, parentId: 'c0' } };
    expect(parseSearchResults({ items: [reply], nextCursor: null })?.items[0]).toEqual(reply);
  });
});

describe('searchTypeParam', () => {
  it('reads a route parameter, defaulting to all', () => {
    expect(searchTypeParam('groups')).toBe('groups');
    expect(searchTypeParam(['posts', 'people'])).toBe('posts');
    expect(searchTypeParam('chats')).toBe('all');
    expect(searchTypeParam(undefined)).toBe('all');
  });
});
