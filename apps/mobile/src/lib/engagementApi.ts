// The engagement API (v0.0.4): comments, reactions, seen-by and polls, and parsing the engagement a
// post carries. Compiled against the server's OpenAPI contract as generated into @beacon/api
// (./contract.ts), as groupsApi.ts is: paths, request bodies, queries and answers. Strict, in the
// style of groupsApi.ts: a part that is there must be well-formed, or it reads as malformed
// (undefined), and lists drop malformed entries so one bad record doesn't hide the rest. Flags follow
// the usual rule: only `true` counts, so the app never offers more than the server allows. A reaction
// type from a newer server is ignored, because the app can't draw it.

import type { components } from '@beacon/api';
import { IDEMPOTENCY_KEY_HEADER, REACTION_TYPES, RECENT_PEOPLE, type Comment, type CommentViewer, type CommentsPage, type Page, type Reactor, type SeenByEntry, type Voter } from '@beacon/core';
import { parseUserSummary } from './accountsApi';
import { isRecord, type ApiClient, type ApiResult } from './api';
import { contractPath, type QueryParams, type RequestJson, type ResponseJson } from './contract';
import { nullableText, parseEvery, parseList, wholeNumber } from './parsing';

type Schemas = components['schemas'];
type ReactionType = Schemas['ReactionType'];

type CommentsQuery = QueryParams<'/posts/{id}/comments', 'get'>;
type CursorPageQuery = QueryParams<'/comments/{id}/replies', 'get'>;
type ReactorsQuery = QueryParams<'/posts/{id}/reactions', 'get'>;

/**
 * What the post and the comment reaction endpoints answer, to setting and to removing a reaction:
 * a comment's reactions, or a post's, which also hold its last reactors (`recent`).
 */
type ReactionAnswer =
  | (ResponseJson<'/posts/{id}/reaction', 'put'> & ResponseJson<'/posts/{id}/reaction', 'delete'>)
  | (ResponseJson<'/comments/{id}/reaction', 'put'> & ResponseJson<'/comments/{id}/reaction', 'delete'>);
/** What the post and the comment "who reacted" endpoints both answer. */
type ReactorsAnswer = ResponseJson<'/posts/{id}/reactions', 'get'> & ResponseJson<'/comments/{id}/reactions', 'get'>;

/** Comments and replies per page: the server's default (it allows up to 50). */
export const COMMENT_PAGE_SIZE = 20;
/** Rows per page of the people lists (who reacted, seen by, voters), which are short rows. */
export const PEOPLE_PAGE_SIZE = 30;

/** What a reaction belongs to. */
export type ReactionTarget = { readonly kind: 'post'; readonly id: string } | { readonly kind: 'comment'; readonly id: string };

export interface CursorQuery {
  /** Null for the first page. */
  readonly cursor?: CursorPageQuery['cursor'] | null;
  readonly limit?: CursorPageQuery['limit'];
}

function reactionPath(target: ReactionTarget): string {
  return target.kind === 'post' ? contractPath('/posts/{id}/reaction', { id: target.id }) : contractPath('/comments/{id}/reaction', { id: target.id });
}

function reactorsPath(target: ReactionTarget): string {
  return target.kind === 'post' ? contractPath('/posts/{id}/reactions', { id: target.id }) : contractPath('/comments/{id}/reactions', { id: target.id });
}

function cursorPage(query: CursorQuery, defaultLimit: number): CursorPageQuery {
  return { cursor: query.cursor ?? undefined, limit: query.limit ?? defaultLimit };
}

// Comments

/**
 * `GET /posts/{id}/comments`: top-level comments, the newest page first and oldest first within a
 * page. `before` is the `olderCursor` of the page after, for "View earlier comments".
 */
export function listComments(
  api: ApiClient,
  postId: string,
  query: { readonly before?: CommentsQuery['before'] | null; readonly limit?: CommentsQuery['limit'] },
  signal?: AbortSignal,
): Promise<ApiResult<ResponseJson<'/posts/{id}/comments', 'get'>>> {
  const params: CommentsQuery = { before: query.before ?? undefined, limit: query.limit ?? COMMENT_PAGE_SIZE };
  return api.request('GET', contractPath('/posts/{id}/comments', { id: postId }), { query: params, signal, parse: parseCommentsPage });
}

/** `GET /comments/{id}/replies`: oldest first. */
export function listReplies(api: ApiClient, commentId: string, query: CursorQuery, signal?: AbortSignal): Promise<ApiResult<ResponseJson<'/comments/{id}/replies', 'get'>>> {
  return api.request('GET', contractPath('/comments/{id}/replies', { id: commentId }), {
    query: cursorPage(query, COMMENT_PAGE_SIZE),
    signal,
    parse: pageOf(parseComment),
  });
}

/**
 * `POST /posts/{id}/comments`. Sending the same `Idempotency-Key` again (a retry after a lost
 * answer) returns the original comment instead of a duplicate. A `parentId` that names a reply
 * attaches the comment to that reply's parent.
 */
export function createComment(
  api: ApiClient,
  postId: string,
  request: RequestJson<'/posts/{id}/comments', 'post'>,
  idempotencyKey?: string,
): Promise<ApiResult<ResponseJson<'/posts/{id}/comments', 'post', 201>>> {
  const body: RequestJson<'/posts/{id}/comments', 'post'> = { body: request.body, parentId: request.parentId ?? null };
  return api.request('POST', contractPath('/posts/{id}/comments', { id: postId }), {
    body,
    headers: idempotencyKey === undefined ? undefined : { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey },
    parse: parseComment,
  });
}

/** `PATCH /comments/{id}`: the server keeps the old text as a revision. */
export function editComment(api: ApiClient, commentId: string, body: string): Promise<ApiResult<ResponseJson<'/comments/{id}', 'patch'>>> {
  const request: RequestJson<'/comments/{id}', 'patch'> = { body };
  return api.request('PATCH', contractPath('/comments/{id}', { id: commentId }), { body: request, parse: parseComment });
}

/** `DELETE /comments/{id}`: deleting a top-level comment hides its replies too. */
export function deleteComment(api: ApiClient, commentId: string): Promise<ApiResult<void>> {
  return api.request('DELETE', contractPath('/comments/{id}', { id: commentId }));
}

// Reactions

/** `PUT /posts/{id}/reaction` or `PUT /comments/{id}/reaction`: replaces the person's reaction. */
export function setReaction(api: ApiClient, target: ReactionTarget, type: ReactionType): Promise<ApiResult<ReactionAnswer>> {
  const body: RequestJson<'/posts/{id}/reaction', 'put'> & RequestJson<'/comments/{id}/reaction', 'put'> = { type };
  return api.request('PUT', reactionPath(target), { body, parse: reactionAnswerParser(target) });
}

/** `DELETE /posts/{id}/reaction` or `DELETE /comments/{id}/reaction`. */
export function removeReaction(api: ApiClient, target: ReactionTarget): Promise<ApiResult<ReactionAnswer>> {
  return api.request('DELETE', reactionPath(target), { parse: reactionAnswerParser(target) });
}

function reactionAnswerParser(target: ReactionTarget): (data: unknown) => ReactionAnswer | undefined {
  return target.kind === 'post' ? parsePostReactionSummary : parseReactionSummary;
}

/** `GET /posts/{id}/reactions` or `GET /comments/{id}/reactions`: newest first; `type` filters. */
export function listReactors(
  api: ApiClient,
  target: ReactionTarget,
  query: CursorQuery & { readonly type?: ReactorsQuery['type'] | null },
  signal?: AbortSignal,
): Promise<ApiResult<ReactorsAnswer>> {
  const params: ReactorsQuery = { type: query.type ?? undefined, ...cursorPage(query, PEOPLE_PAGE_SIZE) };
  return api.request('GET', reactorsPath(target), { query: params, signal, parse: pageOf(parseReactor) });
}

// Seen by

/**
 * `POST /post-views`: 1–50 post IDs (see SEEN_LIMITS). The server ignores posts the person can't
 * read or wrote, and answers 204 either way.
 */
export function reportPostViews(api: ApiClient, postIds: readonly string[]): Promise<ApiResult<void>> {
  const body: RequestJson<'/post-views', 'post'> = { postIds: [...postIds] };
  return api.request('POST', contractPath('/post-views'), { body });
}

/** `GET /posts/{id}/seen-by`: newest first; for the author and the group's admins and moderators. */
export function listSeenBy(api: ApiClient, postId: string, query: CursorQuery, signal?: AbortSignal): Promise<ApiResult<ResponseJson<'/posts/{id}/seen-by', 'get'>>> {
  return api.request('GET', contractPath('/posts/{id}/seen-by', { id: postId }), {
    query: cursorPage(query, PEOPLE_PAGE_SIZE),
    signal,
    parse: (data) => {
      const page = pageOf(parseSeenByEntry)(data);
      return page === undefined || !isRecord(data) ? undefined : { ...page, total: Math.max(wholeNumber(data.total) ?? 0, page.items.length) };
    },
  });
}

// Polls

/** `PUT /posts/{id}/poll/votes`: replaces the person's votes. A closed poll answers 409 `poll_closed`. */
export function votePoll(api: ApiClient, postId: string, optionIds: readonly string[]): Promise<ApiResult<ResponseJson<'/posts/{id}/poll/votes', 'put'>>> {
  const body: RequestJson<'/posts/{id}/poll/votes', 'put'> = { optionIds: [...optionIds] };
  return api.request('PUT', contractPath('/posts/{id}/poll/votes', { id: postId }), { body, parse: parsePoll });
}

/** `DELETE /posts/{id}/poll/votes`: withdraws the person's votes. */
export function withdrawVote(api: ApiClient, postId: string): Promise<ApiResult<ResponseJson<'/posts/{id}/poll/votes', 'delete'>>> {
  return api.request('DELETE', contractPath('/posts/{id}/poll/votes', { id: postId }), { parse: parsePoll });
}

/** `POST /posts/{id}/poll/close`: closing a closed poll returns it unchanged. */
export function closePoll(api: ApiClient, postId: string): Promise<ApiResult<ResponseJson<'/posts/{id}/poll/close', 'post'>>> {
  return api.request('POST', contractPath('/posts/{id}/poll/close', { id: postId }), { parse: parsePoll });
}

/** `GET /posts/{id}/poll/options/{optionId}/voters`: newest first. */
export function listVoters(
  api: ApiClient,
  postId: string,
  optionId: string,
  query: CursorQuery,
  signal?: AbortSignal,
): Promise<ApiResult<ResponseJson<'/posts/{id}/poll/options/{optionId}/voters', 'get'>>> {
  return api.request('GET', contractPath('/posts/{id}/poll/options/{optionId}/voters', { id: postId, optionId }), {
    query: cursorPage(query, PEOPLE_PAGE_SIZE),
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

/** A post's reactions when there are none: no counts and no faces. */
export function noPostReactions(): Schemas['PostReactionSummary'] {
  return { ...noReactions(), recent: [] };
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

/**
 * A post's reactions: `parseReactionSummary`'s, with its last reactors (`recent`). Malformed people
 * are dropped, at most `RECENT_PEOPLE` are kept, and a server from before faces (no `recent`) reads
 * as none.
 */
export function parsePostReactionSummary(data: unknown): Schemas['PostReactionSummary'] | undefined {
  const summary = parseReactionSummary(data);
  if (summary === undefined || !isRecord(data)) return undefined;
  return { ...summary, recent: parseFaces(data.recent) };
}

/** A post's faces (`reactions.recent`, `recentlySeenBy`): well-formed people, at most `RECENT_PEOPLE`; anything else is none. */
export function parseFaces(data: unknown): Schemas['UserSummary'][] {
  return (parseList(data, parseUserSummary) ?? []).slice(0, RECENT_PEOPLE);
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

/** A page of who reacted, as the post, comment and chat message endpoints answer it. */
export function parseReactorsPage(data: unknown): Page<Reactor> | undefined {
  return pageOf(parseReactor)(data);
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
    // A moderator removed it: it's listed as a tombstone (missing from older servers: not removed).
    removedByModerator: data.removedByModerator === true,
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
