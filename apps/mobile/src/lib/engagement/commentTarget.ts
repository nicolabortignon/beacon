// The comment a link points to on a post's screen (a notification about a comment or a reply):
// which step brings it into the list, one at a time, as the thread loads. Earlier comments are
// loaded until it's there, then a reply's thread is opened and, if need be, loaded further; at most
// PAGES_TO_FIND more pages of each, as on the web. A reply that can't be found settles for its
// comment, and so does one whose thread the reader closed after it was opened for them. Pure, so it
// can be unit-tested in Node.

import type { ThreadState } from './thread';

/** A top-level comment, or with `replyId` a reply in its thread. */
export interface CommentTarget {
  readonly commentId: string;
  readonly replyId: string | null;
}

type Param = string | string[] | undefined;

/** From the post route's `commentId` and `replyId`; null without a comment (or with one given twice). */
export function commentTargetFrom(params: { readonly commentId?: Param; readonly replyId?: Param }): CommentTarget | null {
  const single = (value: Param) => (typeof value === 'string' && value !== '' ? value : null);
  const commentId = single(params.commentId);
  return commentId === null ? null : { commentId, replyId: single(params.replyId) };
}

/** How many more pages of comments, or of a thread, are loaded at most to find the comment. */
export const PAGES_TO_FIND = 10;

/** How far the search has gone: the pages it has asked for so far, and the thread it opened. */
export interface TargetSearch {
  readonly olderPages: number;
  readonly replyPages: number;
  readonly openedThread: string | null;
}

export type TargetStep =
  /** Something is loading; look again when it's done. */
  | { readonly kind: 'wait' }
  | { readonly kind: 'older' }
  | { readonly kind: 'show-replies'; readonly parentId: string }
  | { readonly kind: 'more-replies'; readonly parentId: string }
  /** The row to show, by its key in the thread's rows. */
  | { readonly kind: 'found'; readonly key: string }
  | { readonly kind: 'not-found' };

export function nextTargetStep(state: ThreadState, target: CommentTarget, search: TargetSearch): TargetStep {
  if (!state.loaded) return state.status === 'error' ? { kind: 'not-found' } : { kind: 'wait' };
  if (state.status === 'loading') return { kind: 'wait' };

  const parent = state.comments.find((comment) => comment.id === target.commentId);
  if (parent === undefined) {
    const olderFailed = state.status === 'error' && state.request === 'older';
    return state.olderCursor !== null && !olderFailed && search.olderPages < PAGES_TO_FIND ? { kind: 'older' } : { kind: 'not-found' };
  }
  if (target.replyId === null) return { kind: 'found', key: parent.id };

  const replies = state.replies[parent.id];
  const settle: TargetStep = { kind: 'found', key: parent.id };
  // Replies sent here show under the comment even while its thread is closed.
  if (replies?.added.some((reply) => reply.id === target.replyId) === true) return { kind: 'found', key: target.replyId };
  if (replies?.status === 'loading') return { kind: 'wait' };
  if (replies?.status === 'error') return settle;
  // Opened for the reader and closed since: they closed it, so it stays closed.
  if (replies?.loaded === true && !replies.expanded && search.openedThread === parent.id) return settle;
  if (replies === undefined || !replies.loaded || !replies.expanded) return { kind: 'show-replies', parentId: parent.id };
  if (replies.items.some((reply) => reply.id === target.replyId)) return { kind: 'found', key: target.replyId };
  return replies.nextCursor !== null && search.replyPages < PAGES_TO_FIND ? { kind: 'more-replies', parentId: parent.id } : settle;
}
