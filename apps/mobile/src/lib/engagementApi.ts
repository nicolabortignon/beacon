// Typed calls for the v0.0.4 engagement endpoints: comments, reactions, seen-by and polls. Until the
// server's OpenAPI contract has them (and @beacon/api is regenerated), this module is the one place
// that knows their paths and answers, typed with @beacon/core's engagement types. Integration then
// switches the paths to contractPath and the types to ResponseJson here, and nowhere else. As in
// groupsApi.ts, every answer is parsed before screens see it, so a malformed answer becomes an
// `invalid-response` error, not a crash.
//
// What the person may do comes from the server's `viewer` flags: a flag the server leaves out reads
// as false. A reaction type from a newer server is ignored, because the app can't draw it.

import {
  IDEMPOTENCY_KEY_HEADER,
  REACTION_TYPES,
  type Comment,
  type CommentViewer,
  type CommentsPage,
  type CreateCommentRequest,
  type Page,
  type Poll,
  type PollOption,
  type ReactionSummary,
  type ReactionType,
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
import { nullableText, parseList } from './parsing';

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
      return page === undefined || !isRecord(data) ? undefined : { ...page, total: Math.max(count(data.total), page.items.length) };
    },
  });
}

// Polls

/** `PUT /posts/{id}/poll/votes`: replaces the person's votes. A closed poll answers 409. */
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

// Parsing. Lists drop malformed entries, so one bad record doesn't hide the rest.

function pageOf<T>(parseItem: (item: unknown) => T | undefined) {
  return (data: unknown): Page<T> | undefined => {
    if (!isRecord(data)) return undefined;
    const items = parseList(data.items, parseItem);
    const nextCursor = nullableText(data.nextCursor);
    return items === undefined || nextCursor === undefined ? undefined : { items, nextCursor };
  };
}

/** A whole number from zero: anything else (missing, negative, not a number) is 0. */
function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function parseReactionType(value: unknown): ReactionType | undefined {
  return typeof value === 'string' && (REACTION_TYPES as readonly string[]).includes(value) ? (value as ReactionType) : undefined;
}

/** Every type at zero, nobody's reaction: for a comment just posted, or a summary that can't be read. */
export function emptyReactionSummary(): ReactionSummary {
  return { counts: { like: 0, love: 0, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0 }, total: 0, viewerReaction: null };
}

/**
 * A reaction summary. `counts` has every type the app knows, at zero when the server leaves one out;
 * `total` may also count types from a newer server, but is never less than the known counts.
 */
export function parseReactionSummary(data: unknown): ReactionSummary | undefined {
  if (!isRecord(data) || !isRecord(data.counts)) return undefined;
  const source = data.counts;
  const counts = emptyReactionSummary().counts;
  for (const type of REACTION_TYPES) counts[type] = count(source[type]);
  const known = REACTION_TYPES.reduce((sum, type) => sum + counts[type], 0);
  return { counts, total: Math.max(count(data.total), known), viewerReaction: parseReactionType(data.viewerReaction) ?? null };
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

export function parseComment(data: unknown): Comment | undefined {
  if (!isRecord(data) || typeof data.id !== 'string' || typeof data.body !== 'string') return undefined;
  const author = parseUserSummary(data.author);
  const parentId = nullableText(data.parentId);
  const editedAt = nullableText(data.editedAt);
  if (author === undefined || parentId === undefined || editedAt === undefined) return undefined;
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
    reactions: parseReactionSummary(data.reactions) ?? emptyReactionSummary(),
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

function parsePollOption(data: unknown): PollOption | undefined {
  if (!isRecord(data) || typeof data.id !== 'string' || typeof data.text !== 'string') return undefined;
  return { id: data.id, text: data.text, voteCount: count(data.voteCount) };
}

/**
 * A poll. The person's votes only name options the poll has, and its flags offer nothing the server
 * didn't allow. Times that aren't text or null make the poll unreadable: whether it's open depends
 * on them.
 */
export function parsePoll(data: unknown): Poll | undefined {
  if (!isRecord(data)) return undefined;
  const options = parseList(data.options, parsePollOption);
  const closesAt = nullableText(data.closesAt);
  const closedAt = nullableText(data.closedAt);
  if (options === undefined || closesAt === undefined || closedAt === undefined) return undefined;
  const optionIds = new Set(options.map((option) => option.id));
  const viewer = isRecord(data.viewer) ? data.viewer : {};
  return {
    options,
    multipleChoice: data.multipleChoice === true,
    closesAt,
    closedAt,
    voterCount: count(data.voterCount),
    viewerVotes: Array.isArray(data.viewerVotes) ? data.viewerVotes.filter((id: unknown): id is string => typeof id === 'string' && optionIds.has(id)) : [],
    viewer: { canVote: viewer.canVote === true, canClose: viewer.canClose === true },
  };
}
