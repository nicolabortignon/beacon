// Typed calls for search (Capella): `GET /search` and `GET /search/typeahead`, compiled against the
// server's OpenAPI contract as generated into @beacon/api (./contract.ts). Answers are parsed before
// screens see them: a result that doesn't parse is left out rather than breaking the list, and an
// answer that isn't a page of results becomes an `invalid-response` error.

import {
  normaliseSearchQuery,
  parseSearchType,
  type CommentResult,
  type GroupResult,
  type HighlightedText,
  type PersonResult,
  type PostResult,
  type SearchResult,
  type SearchResults,
  type SearchType,
  type TextRange,
  type TypeaheadResults,
} from '@beacon/core';
import { parseUserSummary } from './accountsApi';
import { isRecord, type ApiClient, type ApiResult } from './api';
import { contractPath, type QueryParams } from './contract';
import { parseGroupRef, parseGroupSummary } from './groupsApi';
import { nullableText, parseList, wholeNumber } from './parsing';

/** How many results a page asks for (the server's default). */
export const SEARCH_PAGE_SIZE = 20;
/** How many people and groups typeahead suggests of each. */
export const TYPEAHEAD_SIZE = 5;

type SearchQueryParams = QueryParams<'/search', 'get'>;

export interface SearchRequest {
  /** As typed: it's normalised (control characters as spaces, trimmed) before it's sent. */
  readonly q: string;
  readonly type: SearchType;
  /** Null for the first page. */
  readonly cursor?: string | null;
  readonly limit?: SearchQueryParams['limit'];
}

/** `GET /search`: a page of what the person may see that matches `q`. */
export function search(api: ApiClient, request: SearchRequest, signal?: AbortSignal): Promise<ApiResult<SearchResults>> {
  const query: { [K in keyof SearchQueryParams]: SearchQueryParams[K] | null } = {
    q: normaliseSearchQuery(request.q),
    type: request.type,
    cursor: request.cursor ?? null,
    limit: request.limit ?? SEARCH_PAGE_SIZE,
  };
  return api.request('GET', contractPath('/search'), { query, signal, parse: parseSearchResults });
}

/** Typeahead suggests nothing for these, so the request isn't worth sending. */
export function suggestsNothing(q: string): boolean {
  const normalised = normaliseSearchQuery(q);
  return normalised === '' || normalised.startsWith('#');
}

const NO_SUGGESTIONS: TypeaheadResults = { people: [], groups: [] };

/** `GET /search/typeahead`: people and groups whose names match what's typed so far. */
export async function typeahead(api: ApiClient, q: string, signal?: AbortSignal): Promise<ApiResult<TypeaheadResults>> {
  if (suggestsNothing(q)) return { ok: true, data: NO_SUGGESTIONS };
  return api.request('GET', contractPath('/search/typeahead'), {
    query: { q: normaliseSearchQuery(q), limit: TYPEAHEAD_SIZE },
    signal,
    parse: (data) => {
      if (!isRecord(data)) return undefined;
      const people = parseList(data.people, parsePersonResult);
      const groups = parseList(data.groups, parseGroupResult);
      return people === undefined || groups === undefined ? undefined : { people, groups };
    },
  });
}

// Parsing

export function parseSearchResults(data: unknown): SearchResults | undefined {
  if (!isRecord(data)) return undefined;
  const items = parseList(data.items, parseSearchResult);
  const nextCursor = nullableText(data.nextCursor);
  if (items === undefined || nextCursor === undefined) return undefined;
  return {
    items,
    nextCursor,
    // Extras only `type=all` fills in: missing or malformed reads as none.
    topPeople: parseList(data.topPeople, parsePersonResult) ?? [],
    topGroups: parseList(data.topGroups, parseGroupResult) ?? [],
    morePeople: data.morePeople === true,
    moreGroups: data.moreGroups === true,
    hashtags: parseList(data.hashtags, (tag) => (typeof tag === 'string' ? tag : undefined)) ?? [],
  };
}

/** Ranges that aren't whole numbers are dropped; `highlightSegments` clamps the rest. */
export function parseHighlightedText(data: unknown): HighlightedText | undefined {
  if (!isRecord(data) || typeof data.text !== 'string') return undefined;
  const highlights =
    parseList(data.highlights, (range): TextRange | undefined => {
      if (!isRecord(range)) return undefined;
      const start = wholeNumber(range.start);
      const end = wholeNumber(range.end);
      return start === undefined || end === undefined ? undefined : { start, end };
    }) ?? [];
  return { text: data.text, highlights };
}

export function parsePersonResult(data: unknown): PersonResult | undefined {
  if (!isRecord(data) || data.type !== 'person') return undefined;
  const person = parseUserSummary(data.person);
  if (person === undefined) return undefined;
  const name = parseHighlightedText(data.name) ?? { text: person.displayName, highlights: [] };
  return { type: 'person', person, name };
}

export function parseGroupResult(data: unknown): GroupResult | undefined {
  if (!isRecord(data) || data.type !== 'group') return undefined;
  const group = parseGroupSummary(data.group);
  if (group === undefined) return undefined;
  const name = parseHighlightedText(data.name) ?? { text: group.name, highlights: [] };
  const description = data.description === null || data.description === undefined ? null : (parseHighlightedText(data.description) ?? null);
  return { type: 'group', group, name, description };
}

/** What posts and comments share: where they are, who wrote them and when. */
function parseWritten(data: unknown) {
  if (!isRecord(data) || typeof data.id !== 'string' || typeof data.createdAt !== 'string') return undefined;
  const group = parseGroupRef(data.group);
  const author = parseUserSummary(data.author);
  const editedAt = nullableText(data.editedAt);
  if (group === undefined || author === undefined || editedAt === undefined) return undefined;
  return { id: data.id, group, author, createdAt: data.createdAt, editedAt };
}

export function parsePostResult(data: unknown): PostResult | undefined {
  if (!isRecord(data) || data.type !== 'post') return undefined;
  const post = parseWritten(data.post);
  const snippet = parseHighlightedText(data.snippet);
  if (post === undefined || snippet === undefined) return undefined;
  return { type: 'post', post, snippet };
}

export function parseCommentResult(data: unknown): CommentResult | undefined {
  if (!isRecord(data) || data.type !== 'comment' || !isRecord(data.comment)) return undefined;
  const written = parseWritten(data.comment);
  const snippet = parseHighlightedText(data.snippet);
  const { postId } = data.comment;
  const parentId = nullableText(data.comment.parentId);
  if (written === undefined || snippet === undefined || typeof postId !== 'string' || parentId === undefined) return undefined;
  return { type: 'comment', comment: { ...written, postId, parentId }, snippet };
}

/** A result of any kind, or undefined for a kind this app doesn't know (from a newer server). */
export function parseSearchResult(data: unknown): SearchResult | undefined {
  if (!isRecord(data)) return undefined;
  switch (data.type) {
    case 'person':
      return parsePersonResult(data);
    case 'group':
      return parseGroupResult(data);
    case 'post':
      return parsePostResult(data);
    case 'comment':
      return parseCommentResult(data);
    default:
      return undefined;
  }
}

/** `type` from a route parameter, or `all`. */
export function searchTypeParam(value: string | string[] | undefined): SearchType {
  return parseSearchType(Array.isArray(value) ? value[0] : value);
}
