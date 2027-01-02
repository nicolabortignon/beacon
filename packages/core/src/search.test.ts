import { describe, expect, it } from 'vitest';
import {
  highlightSegments,
  isSearchableQuery,
  normaliseSearchQuery,
  parseSearchType,
  SEARCH_QUERY_TOO_LONG,
  searchQueryProblem,
  searchResultKey,
  type SearchResult,
} from './search';

describe('highlightSegments', () => {
  it('splits text into plain and highlighted pieces', () => {
    expect(
      highlightSegments({
        text: 'The launch plan for launch day',
        highlights: [
          { start: 4, end: 10 },
          { start: 20, end: 26 },
        ],
      }),
    ).toEqual([
      { text: 'The ', highlighted: false },
      { text: 'launch', highlighted: true },
      { text: ' plan for ', highlighted: false },
      { text: 'launch', highlighted: true },
      { text: ' day', highlighted: false },
    ]);
  });

  it('counts in UTF-16 code units, as the server does', () => {
    // The family emoji is 8 code units; 𝒜 is a surrogate pair.
    const text = '👩‍👩‍👧 𝒜x launch';
    expect(highlightSegments({ text, highlights: [{ start: 9, end: 12 }, { start: 13, end: 19 }] })).toEqual([
      { text: '👩‍👩‍👧 ', highlighted: false },
      { text: '𝒜x', highlighted: true },
      { text: ' ', highlighted: false },
      { text: 'launch', highlighted: true },
    ]);
  });

  it('never loses or repeats text, whatever the ranges', () => {
    const text = 'abcdef';
    const segments = highlightSegments({
      text,
      highlights: [
        { start: 4, end: 99 },
        { start: 1, end: 2 },
        { start: 3, end: 3 },
        { start: -5, end: 1 },
      ],
    });
    expect(segments.map((segment) => segment.text).join('')).toBe(text);
    expect(segments).toEqual([
      { text: 'abcd', highlighted: false },
      { text: 'ef', highlighted: true },
    ]);
    expect(highlightSegments({ text: '', highlights: [] })).toEqual([]);
    expect(highlightSegments({ text: 'plain', highlights: [] })).toEqual([{ text: 'plain', highlighted: false }]);
  });
});

describe('queries', () => {
  it('are normalised as the server reads them', () => {
    expect(normaliseSearchQuery('  launch\u0000plan\t ')).toBe('launch plan');
    expect(isSearchableQuery('  ')).toBe(false);
    expect(isSearchableQuery('a')).toBe(true);
    expect(isSearchableQuery('🚀'.repeat(200))).toBe(true);
    expect(isSearchableQuery('a'.repeat(201))).toBe(false);
  });

  it('over 200 characters are refused in the server’s words before they’re sent', () => {
    expect(SEARCH_QUERY_TOO_LONG).toBe('Use at most 200 characters.');
    expect(searchQueryProblem('a'.repeat(201))).toBe(SEARCH_QUERY_TOO_LONG);
    expect(searchQueryProblem('a'.repeat(200))).toBeNull();
    // Characters, not UTF-16 code units, once normalised.
    expect(searchQueryProblem('🚀'.repeat(200))).toBeNull();
    expect(searchQueryProblem(`  ${'a'.repeat(200)}\n `)).toBeNull();
    // Empty is no search at all, for the caller to judge.
    expect(searchQueryProblem('  ')).toBeNull();
  });

  it('read their type from an address, defaulting to all', () => {
    expect(parseSearchType('people')).toBe('people');
    expect(parseSearchType('chats')).toBe('all');
    expect(parseSearchType(undefined)).toBe('all');
  });
});

describe('searchResultKey', () => {
  it('is unique across kinds', () => {
    const summary = { id: 'x', displayName: 'X', jobTitle: null, department: null, photo: null };
    const text = { text: 'x', highlights: [] };
    const group = { id: 'x', name: 'X', privacy: 'open' as const };
    const results: SearchResult[] = [
      { type: 'person', person: summary, name: text },
      { type: 'post', post: { id: 'x', group, author: summary, createdAt: '', editedAt: null }, snippet: text },
      {
        type: 'comment',
        comment: { id: 'x', postId: 'p', parentId: null, group, author: summary, createdAt: '', editedAt: null },
        snippet: text,
      },
    ];
    expect(new Set(results.map(searchResultKey)).size).toBe(3);
  });
});
