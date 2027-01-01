import type {components} from '@beacon/api';
import {IDEMPOTENCY_KEY_HEADER} from '@beacon/core';
import {api, contractData} from './api';

// Beacon's engagement API (v0.0.4): comments, reactions, seen-by and polls, through the generated
// client (lib/api.ts). Paths, parameters, bodies and answers are typed from the server's OpenAPI
// contract; the session cookie goes along, writes carry the CSRF header, and problem+json errors
// arrive as ApiProblemErrors.

type Schemas = components['schemas'];
type ReactionType = Schemas['ReactionType'];

/** Where the thing reacted to lives: a post or a comment. */
export interface ReactionTarget {
  kind: 'post' | 'comment';
  id: string;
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
    contractData(
      api.GET('/api/v1/posts/{id}/comments', {
        params: {path: {id: postId}, query: {before: before || undefined, limit}},
        signal
      })
    ),
  /**
   * Adds a comment, or a reply (`parentId`). Sending the same `idempotencyKey` again returns the
   * original comment instead of a second one.
   */
  createComment: (postId: string, body: Schemas['CreateCommentRequest'], idempotencyKey: string) =>
    contractData(
      api.POST('/api/v1/posts/{id}/comments', {
        params: {path: {id: postId}, header: {[IDEMPOTENCY_KEY_HEADER]: idempotencyKey}},
        body
      })
    ),
  /** A comment's replies, oldest first. */
  replies: (commentId: string, {cursor, limit}: PageParams, signal?: AbortSignal) =>
    contractData(
      api.GET('/api/v1/comments/{id}/replies', {
        params: {path: {id: commentId}, query: {cursor: cursor || undefined, limit}},
        signal
      })
    ),
  editComment: (commentId: string, body: Schemas['UpdateCommentRequest']) =>
    contractData(api.PATCH('/api/v1/comments/{id}', {params: {path: {id: commentId}}, body})),
  deleteComment: (commentId: string) =>
    contractData(api.DELETE('/api/v1/comments/{id}', {params: {path: {id: commentId}}})),

  /** Sets the caller's reaction, replacing any other. */
  setReaction: ({kind, id}: ReactionTarget, type: ReactionType) =>
    kind === 'post'
      ? contractData(api.PUT('/api/v1/posts/{id}/reaction', {params: {path: {id}}, body: {type}}))
      : contractData(
          api.PUT('/api/v1/comments/{id}/reaction', {params: {path: {id}}, body: {type}})
        ),
  clearReaction: ({kind, id}: ReactionTarget) =>
    kind === 'post'
      ? contractData(api.DELETE('/api/v1/posts/{id}/reaction', {params: {path: {id}}}))
      : contractData(api.DELETE('/api/v1/comments/{id}/reaction', {params: {path: {id}}})),
  /** Who reacted, newest first; `type` keeps one reaction. */
  reactors: (
    {kind, id}: ReactionTarget,
    {type, cursor, limit}: PageParams & {type?: ReactionType | null},
    signal?: AbortSignal
  ) => {
    const query = {type: type ?? undefined, cursor: cursor || undefined, limit};
    return kind === 'post'
      ? contractData(api.GET('/api/v1/posts/{id}/reactions', {params: {path: {id}, query}, signal}))
      : contractData(
          api.GET('/api/v1/comments/{id}/reactions', {params: {path: {id}, query}, signal})
        );
  },

  /** Records that the caller has seen these posts (1–50). Their own and unreadable ones are ignored. */
  reportViews: (postIds: string[], {keepalive = false}: {keepalive?: boolean} = {}) =>
    contractData(api.POST('/api/v1/post-views', {body: {postIds}, keepalive})),
  /** Who has seen a post, newest first: for its author and the group's admins and moderators. */
  seenBy: (postId: string, {cursor, limit}: PageParams, signal?: AbortSignal) =>
    contractData(
      api.GET('/api/v1/posts/{id}/seen-by', {
        params: {path: {id: postId}, query: {cursor: cursor || undefined, limit}},
        signal
      })
    ),

  /** Replaces the caller's votes. */
  vote: (postId: string, optionIds: string[]) =>
    contractData(
      api.PUT('/api/v1/posts/{id}/poll/votes', {params: {path: {id: postId}}, body: {optionIds}})
    ),
  withdrawVote: (postId: string) =>
    contractData(api.DELETE('/api/v1/posts/{id}/poll/votes', {params: {path: {id: postId}}})),
  closePoll: (postId: string) =>
    contractData(api.POST('/api/v1/posts/{id}/poll/close', {params: {path: {id: postId}}})),
  /** Who voted for an option, newest first. */
  voters: (postId: string, optionId: string, {cursor, limit}: PageParams, signal?: AbortSignal) =>
    contractData(
      api.GET('/api/v1/posts/{id}/poll/options/{optionId}/voters', {
        params: {path: {id: postId, optionId}, query: {cursor: cursor || undefined, limit}},
        signal
      })
    )
};
