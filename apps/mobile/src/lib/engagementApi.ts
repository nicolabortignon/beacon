// The engagement API (v0.0.4): comments, reactions, seen-by and polls, and parsing the engagement a
// post carries. Strict, in the style of groupsApi.ts: a part that is there must be well-formed, or it
// reads as malformed (undefined), and lists drop malformed entries so one bad record doesn't hide the
// rest. Flags follow the usual rule: only `true` counts, so the app never offers more than the server
// allows. A reaction type from a newer server is ignored, because the app can't draw it.
//
// Until the server's OpenAPI contract has the engagement endpoints (and @beacon/api is regenerated),
// this module is the one place that knows their paths and answers, typed with @beacon/core's
// engagement types. Integration then switches the paths to contractPath and the types to
// ResponseJson here, and nowhere else.

import type { components } from '@beacon/api';
import {
  IDEMPOTENCY_KEY_HEADER,
  REACTION_TYPES,
  type Comment,
  type CommentViewer,
  type CommentsPage,
  type CreateCommentRequest,
  type Page,
  type Poll,
  type ReactionSummary,
  type Reactor,
  type ReactorsPage,
  type RepliesPage,
  type SeenByEntry,
  type SeenByPage,
  type SeenPostsRequest,
  type SetReactionRequest,
  type UpdateCommentRequest,
  type Voter,
  type VoteRequest,
  type VotersPage,
} from '@beacon/core';
import { parseUserSummary } from './accountsApi';
import { isRecord, type ApiClient, type ApiResult } from './api';
import { nullableText, parseEvery, parseList, wholeNumber } from './parsing';

type Schemas = components['schemas'];
type ReactionType = Schemas['ReactionType'];

/** Comments and replies per page: the server's default (it allows up to 50). */
export const COMMENT_PAGE_SIZE = 20;
/** Rows per page of the people lists (who reacted, seen by, voters), which are short rows. */
export const PEOPLE_PAGE_SIZE = 30;

/** What a reaction belongs to. */
export type ReactionTarget = { readonly kind: 'post'; readonly id: string } | { readonly kind: 'comment'; readonly id: string };

export interface CursorQuery {
  /** Null for the first page. */
  readonly cursor?: string | null;
  readonly limit?: number;
}

/** A path under `/api/v1`, with each ID percent-encoded: path`/posts/${id}/comments`. */
function path(strings: TemplateStringsArray, ...ids: readonly string[]): string {
  return strings.reduce((result, part, index) => result + part + (index < ids.length ? encodeURIComponent(ids[index] ?? '') : ''), '');
}

function targetPath(target: ReactionTarget, rest: string): string {
  return target.kind === 'post' ? path`/posts/${target.id}` + rest : path`/comments/${target.id}` + rest;
}

// Comments

/**
 * `GET /posts/{id}/comments`: top-level comments, the newest page first and oldest first within a
 * page. `before` is the `olderCursor` of the page after, for "View earlier comments".
 */
export function listComments(
  api: ApiClient,
  postId: string,
  query: { readonly before?: string | null; readonly limit?: number },
  signal?: AbortSignal,
): Promise<ApiResult<CommentsPage>> {
  return api.request('GET', path`/posts/${postId}/comments`, {
    query: { before: query.before ?? undefined, limit: query.limit ?? COMMENT_PAGE_SIZE },
    signal,
    parse: parseCommentsPage,
  });
}

/** `GET /comments/{id}/replies`: oldest first. */
export function listReplies(api: ApiClient, commentId: string, query: CursorQuery, signal?: AbortSignal): Promise<ApiResult<RepliesPage>> {
  return api.request('GET', path`/comments/${commentId}/replies`, {
    query: { cursor: query.cursor ?? undefined, limit: query.limit ?? COMMENT_PAGE_SIZE },
    signal,
    parse: pageOf(parseComment),
  });
}

/**
 * `POST /posts/{id}/comments`. Sending the same `Idempotency-Key` again (a retry after a lost
 * answer) returns the original comment instead of a duplicate. A `parentId` that names a reply
 * attaches the comment to that reply's parent.
 */
export function createComment(api: ApiClient, postId: string, request: CreateCommentRequest, idempotencyKey?: string): Promise<ApiResult<Comment>> {
  const body: CreateCommentRequest = { body: request.body, parentId: request.parentId ?? null };
  return api.request('POST', path`/posts/${postId}/comments`, {
    body,
    headers: idempotencyKey === undefined ? undefined : { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey },
    parse: parseComment,
  });
}

/** `PATCH /comments/{id}`: the server keeps the old text as a revision. */
export function editComment(api: ApiClient, commentId: string, body: string): Promise<ApiResult<Comment>> {
  const request: UpdateCommentRequest = { body };
  return api.request('PATCH', path`/comments/${commentId}`, { body: request, parse: parseComment });
}

/** `DELETE /comments/{id}`: deleting a top-level comment hides its replies too. */
export function deleteComment(api: ApiClient, commentId: string): Promise<ApiResult<void>> {
  return api.request('DELETE', path`/comments/${commentId}`);
}

// Reactions

/** `PUT /posts/{id}/reaction` or `PUT /comments/{id}/reaction`: replaces the person's reaction. */
export function setReaction(api: ApiClient, target: ReactionTarget, type: ReactionType): Promise<ApiResult<ReactionSummary>> {
  const body: SetReactionRequest = { type };
  return api.request('PUT', targetPath(target, '/reaction'), { body, parse: parseReactionSummary });
}

/** `DELETE /posts/{id}/reaction` or `DELETE /comments/{id}/reaction`. */
export function removeReaction(api: ApiClient, target: ReactionTarget): Promise<ApiResult<ReactionSummary>> {
  return api.request('DELETE', targetPath(target, '/reaction'), { parse: parseReactionSummary });
}

/** `GET /posts/{id}/reactions` or `GET /comments/{id}/reactions`: newest first; `type` filters. */
export function listReactors(
  api: ApiClient,
  target: ReactionTarget,
  query: CursorQuery & { readonly type?: ReactionType | null },
  signal?: AbortSignal,
): Promise<ApiResult<ReactorsPage>> {
  return api.request('GET', targetPath(target, '/reactions'), {
    query: { type: query.type ?? undefined, cursor: query.cursor ?? undefined, limit: query.limit ?? PEOPLE_PAGE_SIZE },
    signal,
    parse: pageOf(parseReactor),
  });
}

// Seen by

/**
 * `POST /post-views`: 1–50 post IDs (see SEEN_LIMITS). The server ignores posts the person can't
 * read or wrote, and answers 204 either way.
 */
export function reportPostViews(api: ApiClient, postIds: readonly string[]): Promise<ApiResult<void>> {
  const body: SeenPostsRequest = { postIds: [...postIds] };
  return api.request('POST', '/post-views', { body });
}

/** `GET /posts/{id}/seen-by`: newest first; for the author and the group's admins and moderators. */
export function listSeenBy(api: ApiClient, postId: string, query: CursorQuery, signal?: AbortSignal): Promise<ApiResult<SeenByPage>> {
  return api.request('GET', path`/posts/${postId}/seen-by`, {
    query: { cursor: query.cursor ?? undefined, limit: query.limit ?? PEOPLE_PAGE_SIZE },
    signal,
    parse: (data) => {
      const page = pageOf(parseSeenByEntry)(data);
      return page === undefined || !isRecord(data) ? undefined : { ...page, total: Math.max(wholeNumber(data.total) ?? 0, page.items.length) };
    },
  });
}

// Polls

/** `PUT /posts/{id}/poll/votes`: replaces the person's votes. A closed poll answers 409 `poll_closed`. */
export function votePoll(api: ApiClient, postId: string, optionIds: readonly string[]): Promise<ApiResult<Poll>> {
  const body: VoteRequest = { optionIds: [...optionIds] };
  return api.request('PUT', path`/posts/${postId}/poll/votes`, { body, parse: parsePoll });
}

/** `DELETE /posts/{id}/poll/votes`: withdraws the person's votes. */
export function withdrawVote(api: ApiClient, postId: string): Promise<ApiResult<Poll>> {
  return api.request('DELETE', path`/posts/${postId}/poll/votes`, { parse: parsePoll });
}

/** `POST /posts/{id}/poll/close`: closing a closed poll returns it unchanged. */
export function closePoll(api: ApiClient, postId: string): Promise<ApiResult<Poll>> {
  return api.request('POST', path`/posts/${postId}/poll/close`, { parse: parsePoll });
}

/** `GET /posts/{id}/poll/options/{optionId}/voters`: newest first. */
export function listVoters(api: ApiClient, postId: string, optionId: string, query: CursorQuery, signal?: AbortSignal): Promise<ApiResult<VotersPage>> {
  return api.request('GET', path`/posts/${postId}/poll/options/${optionId}/voters`, {
    query: { cursor: query.cursor ?? undefined, limit: query.limit ?? PEOPLE_PAGE_SIZE },
    signal,
    parse: pageOf(parseVoter),
  });
}

// Parsing reactions and polls, as posts carry them

const KNOWN_REACTIONS: readonly string[] = REACTION_TYPES;

/** One of Beacon's seven reactions; anything else, such as a reaction from a newer server, is undefined. */
export function parseReactionType(value: unknown): ReactionType | undefined {
  return typeof value === 'string' && KNOWN_REACTIONS.includes(value) ? (value as ReactionType) : undefined;
}

/** No reactions: all seven counts zero. What a post from a server older than 0.0.4 has. */
export function noReactions(): Schemas['ReactionSummary'] {
  const counts = Object.fromEntries(REACTION_TYPES.map((type) => [type, 0])) as Record<ReactionType, number>;
  return { counts, total: 0, viewerReaction: null };
}

/**
 * Reactions on a post or comment: all seven counts and the total as whole numbers, and the person's
 * own reaction or null. A reaction of theirs from a newer server reads as none, so the app only ever
 * shows one of the seven as chosen.
 */
export function parseReactionSummary(data: unknown): Schemas['ReactionSummary'] | undefined {
  if (!isRecord(data) || !isRecord(data.counts)) return undefined;
  const { counts } = noReactions();
  for (const type of REACTION_TYPES) {
    const count = wholeNumber(data.counts[type]);
    if (count === undefined) return undefined;
    counts[type] = count;
  }
  const total = wholeNumber(data.total);
  if (total === undefined || (data.viewerReaction !== null && typeof data.viewerReaction !== 'string')) return undefined;
  return { counts, total, viewerReaction: parseReactionType(data.viewerReaction) ?? null };
}

export function parsePollOption(data: unknown): Schemas['PollOption'] | undefined {
  if (!isRecord(data) || typeof data.id !== 'string' || typeof data.text !== 'string') return undefined;
  const voteCount = wholeNumber(data.voteCount);
  return voteCount === undefined ? undefined : { id: data.id, text: data.text, voteCount };
}

/** Only flags that are exactly `true` count. */
export function parsePollViewer(data: unknown): Schemas['PollViewer'] {
  const flags = isRecord(data) ? data : {};
  return { canVote: flags.canVote === true, canClose: flags.canClose === true };
}

/** A poll: every option well-formed, the person's votes naming its options, and its times as text or null. */
export function parsePoll(data: unknown): Schemas['Poll'] | undefined {
  if (!isRecord(data)) return undefined;
  const options = parseEvery(data.options, parsePollOption);
  if (options === undefined) return undefined;
  const optionIds = new Set(options.map((option) => option.id));
  const viewerVotes = parseEvery(data.viewerVotes, (id) => (typeof id === 'string' && optionIds.has(id) ? id : undefined));
  const closesAt = nullableText(data.closesAt);
  const closedAt = nullableText(data.closedAt);
  const voterCount = wholeNumber(data.voterCount);
  if (viewerVotes === undefined || closesAt === undefined || closedAt === undefined || voterCount === undefined) return undefined;
  return {
    options,
    // Anything but `true` reads as single choice, the narrower way to vote.
    multipleChoice: data.multipleChoice === true,
    closesAt,
    closedAt,
    voterCount,
    viewerVotes,
    viewer: parsePollViewer(data.viewer),
  };
}

// Parsing comments and the people lists

function pageOf<T>(parseItem: (item: unknown) => T | undefined) {
  return (data: unknown): Page<T> | undefined => {
    if (!isRecord(data)) return undefined;
    const items = parseList(data.items, parseItem);
    const nextCursor = nullableText(data.nextCursor);
    return items === undefined || nextCursor === undefined ? undefined : { items, nextCursor };
  };
}

/** A count from a list or comment: a whole number, or 0 when it's missing or malformed. */
function count(value: unknown): number {
  return wholeNumber(value) ?? 0;
}

function parseReactor(data: unknown): Reactor | undefined {
  if (!isRecord(data)) return undefined;
  const user = parseUserSummary(data.user);
  const type = parseReactionType(data.type);
  if (user === undefined || type === undefined) return undefined;
  return { user, type, reactedAt: typeof data.reactedAt === 'string' ? data.reactedAt : '' };
}

/** Only flags that are exactly `true` count. */
function parseCommentViewer(data: unknown): CommentViewer {
  const flags = isRecord(data) ? data : {};
  return { canEdit: flags.canEdit === true, canDelete: flags.canDelete === true, canReply: flags.canReply === true, canReact: flags.canReact === true };
}

/**
 * A comment. As with posts, its reactions, if there, must be well-formed: showing a comment without
 * them would misrepresent it.
 */
export function parseComment(data: unknown): Comment | undefined {
  if (!isRecord(data) || typeof data.id !== 'string' || typeof data.body !== 'string') return undefined;
  const author = parseUserSummary(data.author);
  const parentId = nullableText(data.parentId);
  const editedAt = nullableText(data.editedAt);
  const reactions = data.reactions === undefined ? noReactions() : parseReactionSummary(data.reactions);
  if (author === undefined || parentId === undefined || editedAt === undefined || reactions === undefined) return undefined;
  return {
    id: data.id,
    postId: typeof data.postId === 'string' ? data.postId : '',
    parentId,
    author,
    body: data.body,
    createdAt: typeof data.createdAt === 'string' ? data.createdAt : '',
    editedAt,
    // Replies never have replies of their own.
    replyCount: parentId === null ? count(data.replyCount) : 0,
    reactions,
    viewer: parseCommentViewer(data.viewer),
  };
}

function parseCommentsPage(data: unknown): CommentsPage | undefined {
  if (!isRecord(data)) return undefined;
  const items = parseList(data.items, parseComment);
  const olderCursor = nullableText(data.olderCursor);
  if (items === undefined || olderCursor === undefined) return undefined;
  return { items, olderCursor, total: Math.max(count(data.total), items.length) };
}

function parseSeenByEntry(data: unknown): SeenByEntry | undefined {
  if (!isRecord(data)) return undefined;
  const user = parseUserSummary(data.user);
  return user === undefined ? undefined : { user, seenAt: typeof data.seenAt === 'string' ? data.seenAt : '' };
}

function parseVoter(data: unknown): Voter | undefined {
  if (!isRecord(data)) return undefined;
  const user = parseUserSummary(data.user);
  return user === undefined ? undefined : { user, votedAt: typeof data.votedAt === 'string' ? data.votedAt : '' };
}
