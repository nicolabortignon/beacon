// The search screen's state and wording, without React: submitted searches, the type filter, next
// pages, stale answers, the rows to show, where each result leads and what screen readers hear.
// Pure, so it can be unit-tested in Node.

import {
  highlightSegments,
  normaliseSearchQuery,
  searchQueryProblem,
  searchResultKey,
  type GroupResult,
  type HighlightedText,
  type PersonResult,
  type SearchResult,
  type SearchResults,
  type SearchType,
} from '@beacon/core';
import type { ApiError } from './api';
import { memberCountLabel, privacyLabel } from './groups';
import { apiErrorMessage, retryAfterText, type ErrorMessage } from './messages';
import { jobLine } from './profile';
import { formatTimeAgo, parseTime } from './time';

/** Typing pauses this long before suggestions are asked for. */
export const TYPEAHEAD_DEBOUNCE_MS = 250;

export const SEARCH_TYPE_LABELS: Readonly<Record<SearchType, string>> = {
  all: 'All',
  people: 'People',
  groups: 'Groups',
  posts: 'Posts',
  comments: 'Comments',
};

export type SearchRequestKind = 'search' | 'load-more';

export interface SearchState {
  /** The submitted search the results belong to (normalised); empty before the first one. */
  readonly query: string;
  readonly type: SearchType;
  readonly items: readonly SearchResult[];
  readonly topPeople: readonly PersonResult[];
  readonly topGroups: readonly GroupResult[];
  readonly morePeople: boolean;
  readonly moreGroups: boolean;
  readonly hashtags: readonly string[];
  readonly nextCursor: string | null;
  /** The latest request, and how it went. `idle`: nothing searched yet. */
  readonly request: SearchRequestKind;
  readonly status: 'idle' | 'loading' | 'done' | 'error';
  readonly error: ApiError | null;
  /** Only the answer to this request is used; answers to earlier ones are stale. */
  readonly requestId: number;
}

export type SearchAction =
  | {
      readonly type: 'start';
      readonly request: SearchRequestKind;
      readonly requestId: number;
      readonly query?: string;
      readonly searchType?: SearchType;
    }
  | { readonly type: 'page'; readonly requestId: number; readonly page: SearchResults }
  | { readonly type: 'failed'; readonly requestId: number; readonly error: ApiError }
  | { readonly type: 'clear' };

export const initialSearchState: SearchState = {
  query: '',
  type: 'all',
  items: [],
  topPeople: [],
  topGroups: [],
  morePeople: false,
  moreGroups: false,
  hashtags: [],
  nextCursor: null,
  request: 'search',
  status: 'idle',
  error: null,
  requestId: 0,
};

export function searchReducer(state: SearchState, action: SearchAction): SearchState {
  switch (action.type) {
    case 'start':
      if (action.request === 'search') {
        // A new search, or another type: from the first page, with nothing of the old results.
        return {
          ...initialSearchState,
          query: normaliseSearchQuery(action.query ?? state.query),
          type: action.searchType ?? state.type,
          status: 'loading',
          requestId: action.requestId,
        };
      }
      if (!canLoadMore(state) && !(state.status === 'error' && state.request === 'load-more')) return state;
      return { ...state, request: 'load-more', status: 'loading', error: null, requestId: action.requestId };
    case 'page': {
      if (action.requestId !== state.requestId) return state;
      const { page } = action;
      if (state.request === 'load-more') {
        // Pages can shift while someone writes: skip what's already listed.
        const listed = new Set(state.items.map(searchResultKey));
        const items = [...state.items, ...page.items.filter((item) => !listed.has(searchResultKey(item)))];
        return { ...state, items, nextCursor: page.nextCursor, status: 'done', error: null };
      }
      return {
        ...state,
        items: page.items,
        topPeople: page.topPeople,
        topGroups: page.topGroups,
        morePeople: page.morePeople,
        moreGroups: page.moreGroups,
        hashtags: page.hashtags,
        nextCursor: page.nextCursor,
        status: 'done',
        error: null,
      };
    }
    case 'failed':
      // The results stay as they were, so a failed next page doesn't empty the list.
      return action.requestId === state.requestId ? { ...state, status: 'error', error: action.error } : state;
    case 'clear':
      return { ...initialSearchState, type: state.type, requestId: state.requestId };
  }
}

/** True when the list can ask for its next page. */
export function canLoadMore(state: SearchState): boolean {
  return state.status === 'done' && state.nextCursor !== null;
}

/** What submitting the search field does. */
export type SearchSubmission =
  /** Searches `query`, as the server will read it. */
  | { readonly kind: 'search'; readonly query: string }
  /** Says `message` at the field instead: the server would refuse the query. */
  | { readonly kind: 'invalid'; readonly message: string }
  /** Nothing: the field is empty. */
  | { readonly kind: 'empty' };

/** What submitting `text` from the search field does. Too long is said as the web says it. */
export function searchSubmission(text: string): SearchSubmission {
  const query = normaliseSearchQuery(text);
  if (query === '') return { kind: 'empty' };
  const problem = searchQueryProblem(query);
  return problem !== null ? { kind: 'invalid', message: problem } : { kind: 'search', query };
}

/** What the screen shows. */
export type SearchView = 'suggestions' | 'idle' | 'searching' | 'failed' | 'no-results' | 'results';

/**
 * What the screen shows for `state` with `text` in the search field: suggestions while the text
 * differs from the search shown, otherwise where that search is. A failed next page keeps the
 * results, with the error under them.
 */
export function searchView(state: SearchState, text: string): SearchView {
  const typed = normaliseSearchQuery(text);
  if (typed !== '' && typed !== state.query) return 'suggestions';
  switch (state.status) {
    case 'idle':
      return 'idle';
    case 'loading':
      return state.request === 'search' ? 'searching' : 'results';
    case 'error':
      return searchRows(state).length === 0 ? 'failed' : 'results';
    case 'done':
      return searchRows(state).length === 0 ? 'no-results' : 'results';
  }
}

/** A row of the results list. */
export type SearchRow =
  | { readonly kind: 'header'; readonly key: string; readonly title: string }
  | { readonly kind: 'result'; readonly key: string; readonly result: SearchResult }
  | { readonly kind: 'see-all'; readonly key: string; readonly type: 'people' | 'groups'; readonly label: string };

/**
 * The rows to show, in order. `all` shows the best people and groups first, each with "See all"
 * when there are more, then posts and comments under their own heading.
 */
export function searchRows(state: SearchState): SearchRow[] {
  const results = (items: readonly SearchResult[]): SearchRow[] =>
    items.map((result) => ({ kind: 'result', key: searchResultKey(result), result }));
  if (state.type !== 'all') return results(state.items);
  const rows: SearchRow[] = [];
  if (state.topPeople.length > 0) {
    rows.push({ kind: 'header', key: 'header:people', title: 'People' }, ...results(state.topPeople));
    if (state.morePeople) rows.push({ kind: 'see-all', key: 'see-all:people', type: 'people', label: 'See all people' });
  }
  if (state.topGroups.length > 0) {
    rows.push({ kind: 'header', key: 'header:groups', title: 'Groups' }, ...results(state.topGroups));
    if (state.moreGroups) rows.push({ kind: 'see-all', key: 'see-all:groups', type: 'groups', label: 'See all groups' });
  }
  if (state.items.length > 0) {
    // A heading only when there's something above to set it apart from.
    if (rows.length > 0) rows.push({ kind: 'header', key: 'header:content', title: 'Posts and comments' });
    rows.push(...results(state.items));
  }
  return rows;
}

/** Where a result leads. Comments open their post: the app has no screen for one comment. */
export type SearchRoute =
  | { readonly pathname: '/people/[id]'; readonly params: { readonly id: string } }
  | { readonly pathname: '/groups/[id]'; readonly params: { readonly id: string } }
  | { readonly pathname: '/posts/[id]'; readonly params: { readonly id: string } };

export function resultRoute(result: SearchResult): SearchRoute {
  switch (result.type) {
    case 'person':
      return { pathname: '/people/[id]', params: { id: result.person.id } };
    case 'group':
      return { pathname: '/groups/[id]', params: { id: result.group.id } };
    case 'post':
      return { pathname: '/posts/[id]', params: { id: result.post.id } };
    case 'comment':
      return { pathname: '/posts/[id]', params: { id: result.comment.postId } };
  }
}

/** What pressing a result does, for screen readers. */
export function resultHint(result: SearchResult): string {
  switch (result.type) {
    case 'person':
      return 'Opens their profile';
    case 'group':
      return 'Opens the group';
    case 'post':
      return 'Opens the post';
    case 'comment':
      return 'Opens the post it’s on';
  }
}

/** The metadata line under a post or comment: "Engines · 2 hours ago · edited". */
export function writtenMeta(group: string, createdAt: string, editedAt: string | null, now: number): string {
  const time = parseTime(createdAt);
  return [group, time === null ? null : formatTimeAgo(time, now), editedAt !== null ? 'edited' : null].filter((part) => part !== null).join(' · ');
}

/** The first line of a post or comment result: who wrote it, and what it is. */
export function resultTitle(result: SearchResult): string {
  switch (result.type) {
    case 'person':
      return result.person.displayName;
    case 'group':
      return result.group.name;
    case 'post':
      return result.post.author.displayName;
    case 'comment':
      return `${result.comment.author.displayName} ${result.comment.parentId === null ? 'commented' : 'replied'}`;
  }
}

/** Everything a row says, in reading order, as one label: "Post by Ada Lovelace in Engines, 2 hours ago: …". */
export function resultAccessibilityLabel(result: SearchResult, now: number): string {
  const when = (createdAt: string) => {
    const time = parseTime(createdAt);
    return time === null ? null : formatTimeAgo(time, now);
  };
  const join = (parts: readonly (string | null)[]) => parts.filter((part) => part !== null && part !== '').join(', ');
  switch (result.type) {
    case 'person':
      return join([result.person.displayName, jobLine(result.person)]);
    case 'group': {
      const { group } = result;
      const facts = join([group.name, `${privacyLabel(group.privacy).toLowerCase()} group`, memberCountLabel(group.memberCount)]);
      return result.description === null ? facts : `${facts}: ${result.description.text}`;
    }
    case 'post': {
      const { post } = result;
      return `${join([`Post by ${post.author.displayName} in ${post.group.name}`, when(post.createdAt), post.editedAt !== null ? 'edited' : null])}: ${result.snippet.text}`;
    }
    case 'comment': {
      const { comment } = result;
      const what = comment.parentId === null ? 'Comment' : 'Reply';
      return `${join([`${what} by ${comment.author.displayName} on a post in ${comment.group.name}`, when(comment.createdAt), comment.editedAt !== null ? 'edited' : null])}: ${result.snippet.text}`;
    }
  }
}

/** A piece of a highlighted text, with a key for rendering it as a nested `Text`. */
export interface HighlightPiece {
  readonly key: string;
  readonly text: string;
  readonly highlighted: boolean;
}

/** The pieces to render a highlighted text with: plain text and marked text, in order. */
export function highlightPieces(text: HighlightedText): HighlightPiece[] {
  return highlightSegments(text).map((segment, index) => ({ key: String(index), ...segment }));
}

/** Read out when a search finishes, so screen reader users know the results changed. */
export function searchAnnouncement(state: SearchState): string | null {
  if (state.query === '' || state.request !== 'search' || state.status !== 'done') return null;
  const count = state.items.length + state.topPeople.length + state.topGroups.length;
  const more = state.nextCursor !== null || state.morePeople || state.moreGroups;
  const quoted = `‘${state.query}’`;
  if (count === 0) return `No results for ${quoted}.`;
  if (more) return `More than ${count} results for ${quoted}.`;
  return count === 1 ? `1 result for ${quoted}.` : `${count} results for ${quoted}.`;
}

/** What to say when a search finds nothing. */
export function noResultsMessage(state: Pick<SearchState, 'query' | 'type' | 'hashtags'>): ErrorMessage {
  const title = `No results for ‘${state.query}’`;
  if (state.hashtags.length > 0) {
    if (state.type === 'people' || state.type === 'groups' || state.type === 'comments') {
      return { title, detail: 'Hashtags find posts. Choose All or Posts, or search without the #.' };
    }
    return { title, detail: 'No posts you can see use these hashtags yet. Check the spelling, or search without the #.' };
  }
  switch (state.type) {
    case 'people':
      return { title, detail: 'Check the spelling, or search by job title or department.' };
    case 'groups':
      return { title, detail: 'Check the spelling, or try a word from the group’s description.' };
    default:
      return { title, detail: 'Check the spelling, try fewer words, or search for a “quoted phrase”.' };
  }
}

/** A failed search, explained: the server's own words for a query it refused. */
export function searchErrorMessage(error: ApiError): ErrorMessage {
  if (error.kind === 'http') {
    const field = error.fieldErrors.find((fieldError) => fieldError.field === 'q');
    if (error.code === 'validation_failed' && field !== undefined) {
      return { title: 'This search can’t be run', detail: field.message };
    }
    if (error.code === 'busy') {
      return { title: 'The search took too long', detail: error.detail ?? 'Try more specific words.' };
    }
    if (error.code === 'rate_limited') {
      return { title: 'Too many searches', detail: retryAfterText(error.retryAfterSeconds) };
    }
  }
  return apiErrorMessage(error);
}
