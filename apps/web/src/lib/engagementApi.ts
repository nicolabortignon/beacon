import {
  type ApiProblem,
  CLIENT_HEADER,
  type Comment,
  type CommentsPage,
  type CreateCommentRequest,
  IDEMPOTENCY_KEY_HEADER,
  type Poll,
  type ReactionSummary,
  type ReactionType,
  type ReactorsPage,
  type RepliesPage,
  type SeenByPage,
  type UpdateCommentRequest,
  type VotersPage
} from '@beacon/core';
import {ApiProblemError, parseRetryAfter, UNSAFE_METHODS} from './http';

// Beacon's engagement API (v0.0.4): comments, reactions, seen-by and polls.
//
// The generated client (@beacon/api) doesn't have these endpoints yet, so they're called here,
// typed from @beacon/core, with the same conventions as lib/api.ts: same origin (the session
// cookie goes along), JSON, the CSRF header on writes, and problem+json errors as
// ApiProblemErrors. Once the server's contract has them, each call switches to `api` and
// `contractData`, in this file only.

/** Where the thing reacted to lives: a post or a comment. */
export interface ReactionTarget {
  kind: 'post' | 'comment';
  id: string;
}

interface RequestOptions {
  query?: Record<string, string | number | null | undefined>;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** Let the request outlive the page (for reports sent as it's hidden). */
  keepalive?: boolean;
}

async function readProblem(response: Response): Promise<ApiProblem | undefined> {
  try {
    const problem: unknown = await response.json();
    return typeof problem === 'object' && problem !== null ? (problem as ApiProblem) : undefined;
  } catch {
    return undefined;
  }
}

async function request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
  const url = new URL(`/api/v1${path}`, window.location.origin);
  for (const [name, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined && value !== null && value !== '') {
      url.searchParams.set(name, String(value));
    }
  }
  const headers = new Headers(options.headers);
  headers.set('Accept', 'application/json');
  if (UNSAFE_METHODS.has(method)) headers.set(CLIENT_HEADER, 'web');
  let body: string | undefined;
  if (options.body !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(options.body);
  }
  const response = await fetch(url, {
    method,
    headers,
    body,
    signal: options.signal,
    keepalive: options.keepalive,
    credentials: 'same-origin'
  });
  if (!response.ok) {
    throw new ApiProblemError(
      response.status,
      await readProblem(response),
      response.status === 429 ? parseRetryAfter(response.headers.get('Retry-After')) : undefined
    );
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

const segment = encodeURIComponent;

function targetPath({kind, id}: ReactionTarget): string {
  return `/${kind === 'post' ? 'posts' : 'comments'}/${segment(id)}`;
}

interface PageParams {
  cursor?: string | null;
  limit?: number;
}

export const engagementApi = {
  /** Top-level comments: the newest page first (no `before`), oldest first within a page. */
  comments: (
    postId: string,
    {before, limit}: {before?: string | null; limit?: number},
    signal?: AbortSignal
  ) =>
    request<CommentsPage>('GET', `/posts/${segment(postId)}/comments`, {
      query: {before, limit},
      signal
    }),
  /**
   * Adds a comment, or a reply (`parentId`). Sending the same `idempotencyKey` again returns the
   * original comment instead of a second one.
   */
  createComment: (postId: string, body: CreateCommentRequest, idempotencyKey: string) =>
    request<Comment>('POST', `/posts/${segment(postId)}/comments`, {
      body,
      headers: {[IDEMPOTENCY_KEY_HEADER]: idempotencyKey}
    }),
  /** A comment's replies, oldest first. */
  replies: (commentId: string, {cursor, limit}: PageParams, signal?: AbortSignal) =>
    request<RepliesPage>('GET', `/comments/${segment(commentId)}/replies`, {
      query: {cursor, limit},
      signal
    }),
  editComment: (commentId: string, body: UpdateCommentRequest) =>
    request<Comment>('PATCH', `/comments/${segment(commentId)}`, {body}),
  deleteComment: (commentId: string) =>
    request<void>('DELETE', `/comments/${segment(commentId)}`),

  /** Sets the caller's reaction, replacing any other. */
  setReaction: (target: ReactionTarget, type: ReactionType) =>
    request<ReactionSummary>('PUT', `${targetPath(target)}/reaction`, {body: {type}}),
  clearReaction: (target: ReactionTarget) =>
    request<ReactionSummary>('DELETE', `${targetPath(target)}/reaction`),
  /** Who reacted, newest first; `type` keeps one reaction. */
  reactors: (
    target: ReactionTarget,
    {type, cursor, limit}: PageParams & {type?: ReactionType | null},
    signal?: AbortSignal
  ) =>
    request<ReactorsPage>('GET', `${targetPath(target)}/reactions`, {
      query: {type, cursor, limit},
      signal
    }),

  /** Records that the caller has seen these posts (1–50). Their own and unreadable ones are ignored. */
  reportViews: (postIds: string[], {keepalive = false}: {keepalive?: boolean} = {}) =>
    request<void>('POST', '/post-views', {body: {postIds}, keepalive}),
  /** Who has seen a post, newest first: for its author and the group's admins and moderators. */
  seenBy: (postId: string, {cursor, limit}: PageParams, signal?: AbortSignal) =>
    request<SeenByPage>('GET', `/posts/${segment(postId)}/seen-by`, {
      query: {cursor, limit},
      signal
    }),

  /** Replaces the caller's votes. */
  vote: (postId: string, optionIds: string[]) =>
    request<Poll>('PUT', `/posts/${segment(postId)}/poll/votes`, {body: {optionIds}}),
  withdrawVote: (postId: string) =>
    request<Poll>('DELETE', `/posts/${segment(postId)}/poll/votes`),
  closePoll: (postId: string) => request<Poll>('POST', `/posts/${segment(postId)}/poll/close`),
  /** Who voted for an option, newest first. */
  voters: (postId: string, optionId: string, {cursor, limit}: PageParams, signal?: AbortSignal) =>
    request<VotersPage>(
      'GET',
      `/posts/${segment(postId)}/poll/options/${segment(optionId)}/voters`,
      {query: {cursor, limit}, signal}
    )
};
