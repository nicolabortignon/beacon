/**
 * Beacon search (Capella): people, groups, posts and comments, permission-aware, with typeahead.
 * Request and response shapes shared by the web and mobile apps, and the helpers both use to show
 * results.
 *
 * Mirrors the contract in docs/plans/2027-01-01-capella-search.md. search.contract.ts checks that
 * these are exactly the types generated from the server's OpenAPI contract (@beacon/api).
 *
 * The server never returns HTML: snippets are plain text with highlight ranges, which the apps
 * render as text spans (`highlightSegments`).
 */

import type { UserSummary } from './accounts';
import type { GroupRef, GroupSummary } from './groups';

/** What `GET /search` looks through. `all`: posts and comments, with the best people and groups first. */
export type SearchType = 'all' | 'people' | 'groups' | 'posts' | 'comments';

/** The types, in the order the apps offer them. */
export const SEARCH_TYPES: readonly SearchType[] = ['all', 'people', 'groups', 'posts', 'comments'];

/** A range of a text, in UTF-16 code units (JavaScript string indices), end exclusive. */
export interface TextRange {
  start: number;
  end: number;
}

/** Plain text and the parts to highlight: sorted, not overlapping, never inside a surrogate pair. */
export interface HighlightedText {
  text: string;
  highlights: TextRange[];
}

export interface PersonResult {
  type: 'person';
  person: UserSummary;
  /** Their name, with the query's words highlighted. */
  name: HighlightedText;
}

export interface GroupResult {
  type: 'group';
  group: GroupSummary;
  /** Its name, with the query's words highlighted. */
  name: HighlightedText;
  /** A snippet of its description, with matches highlighted; null when it has none. */
  description: HighlightedText | null;
}

/** A post, as search results show it. */
export interface SearchPost {
  id: string;
  group: GroupRef;
  author: UserSummary;
  createdAt: string;
  editedAt: string | null;
}

export interface PostResult {
  type: 'post';
  post: SearchPost;
  /** What it says, as plain text, with matches highlighted. */
  snippet: HighlightedText;
}

/** A comment or reply, as search results show it. */
export interface SearchComment {
  id: string;
  /** The post it's on: results link there. */
  postId: string;
  /** The comment it replies to, or null for a top-level comment. */
  parentId: string | null;
  /** The group of its post. */
  group: GroupRef;
  author: UserSummary;
  createdAt: string;
  editedAt: string | null;
}

export interface CommentResult {
  type: 'comment';
  comment: SearchComment;
  /** What it says, as plain text, with matches highlighted. */
  snippet: HighlightedText;
}

/** Something search found: tell them apart by `type`. */
export type SearchResult = PersonResult | GroupResult | PostResult | CommentResult;

/** `GET /search?q=&type=&cursor=&limit=` */
export interface SearchResults {
  /** This page of results of the chosen type, best first. For `all`: posts and comments, together. */
  items: SearchResult[];
  nextCursor: string | null;
  /** `all`, first page only: the best 3 people. Otherwise empty. */
  topPeople: PersonResult[];
  /** `all`, first page only: the best 3 groups. Otherwise empty. */
  topGroups: GroupResult[];
  /** `all`, first page only: whether `type=people` finds more people than `topPeople`. */
  morePeople: boolean;
  /** `all`, first page only: whether `type=groups` finds more groups than `topGroups`. */
  moreGroups: boolean;
  /** The hashtags the query filtered posts by, normalised (NFC, lowercase, without '#'). */
  hashtags: string[];
}

/** `GET /search/typeahead?q=&limit=` */
export interface TypeaheadResults {
  /** The best matching people, by name. */
  people: PersonResult[];
  /** The best matching groups the caller can see, by name. */
  groups: GroupResult[];
}

export const SEARCH_LIMITS = {
  /** Longest query, in characters (code points). */
  maxQueryLength: 200,
  /** Most hashtags in one query. */
  maxHashtags: 5,
  defaultLimit: 20,
  maxLimit: 50,
  typeaheadDefault: 5,
  typeaheadMax: 10,
  /** People and groups shown above posts and comments by `all`. */
  topResults: 3,
  /** Longest snippet, in characters, before its ellipses. */
  snippetLength: 240,
} as const;

/** A piece of a highlighted text: render `highlighted` pieces as marked text spans. */
export interface TextSegment {
  text: string;
  highlighted: boolean;
}

/**
 * Splits a highlighted text into the pieces to render, in order. Ranges that are out of order,
 * overlapping or out of bounds are clamped and skipped rather than trusted, so a bad answer can
 * never break or duplicate text.
 */
export function highlightSegments({ text, highlights }: HighlightedText): TextSegment[] {
  const segments: TextSegment[] = [];
  let at = 0;
  for (const { start, end } of highlights) {
    const from = Math.max(at, Math.min(start, text.length));
    const to = Math.min(Math.max(end, from), text.length);
    if (to <= from) continue;
    if (from > at) segments.push({ text: text.slice(at, from), highlighted: false });
    segments.push({ text: text.slice(from, to), highlighted: true });
    at = to;
  }
  if (at < text.length) segments.push({ text: text.slice(at), highlighted: false });
  return segments;
}

/** The query text as the server will read it: control characters as spaces, trimmed. */
export function normaliseSearchQuery(q: string): string {
  return q.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim();
}

/** Whether `q` is a query the server takes: 1 to 200 characters once normalised. */
export function isSearchableQuery(q: string): boolean {
  const normalised = normaliseSearchQuery(q);
  return normalised !== '' && [...normalised].length <= SEARCH_LIMITS.maxQueryLength;
}

/** The server's words for a query over the limit. */
export const SEARCH_QUERY_TOO_LONG = `Use at most ${SEARCH_LIMITS.maxQueryLength} characters.`;

/**
 * What's wrong with `q` as a search, in the server's words, so the apps can say so without
 * sending it; `null` when nothing is. An empty query is for the caller to judge: it's no search.
 */
export function searchQueryProblem(q: string): string | null {
  return [...normaliseSearchQuery(q)].length > SEARCH_LIMITS.maxQueryLength ? SEARCH_QUERY_TOO_LONG : null;
}

/** `type` from an address or a link, or `all` when it isn't one. */
export function parseSearchType(value: unknown): SearchType {
  return SEARCH_TYPES.includes(value as SearchType) ? (value as SearchType) : 'all';
}

/** A stable key for a result, unique across kinds. */
export function searchResultKey(result: SearchResult): string {
  switch (result.type) {
    case 'person':
      return `person:${result.person.id}`;
    case 'group':
      return `group:${result.group.id}`;
    case 'post':
      return `post:${result.post.id}`;
    case 'comment':
      return `comment:${result.comment.id}`;
  }
}
