// A post's comments without React: top-level comments a page at a time (the newest page first,
// oldest first within it, "View earlier comments" above), replies under each comment on request,
// comments the person is sending, and changes to comments (edits, reactions, deletions). It ignores
// stale answers, as feeds do (feed.ts). Pure, so it can be unit-tested in Node.

import type { Comment, CommentsPage, RepliesPage, UserSummary } from '@beacon/core';
import type { ApiError } from '../api';
import type { Segment } from '../composer/segments';
import { isNewer } from '../feed';
import type { ReplyTarget } from './commentDraft';
import type { CommentAttempt, CommentDraft, CommentFailure } from './commentSubmission';

/** A comment the person is sending, or that wasn't sent. */
export interface PendingComment {
  /** Stays the same across attempts, unlike the Idempotency-Key. */
  readonly localId: string;
  readonly draft: CommentDraft;
  /** What the person wrote, to put back in the comment bar. */
  readonly segments: readonly Segment[];
  readonly replyTo: ReplyTarget | null;
  /** The person, shown as the author. */
  readonly author: UserSummary;
  readonly createdAt: string;
  readonly status: 'sending' | 'failed';
  readonly failure: CommentFailure | null;
  /** The last attempt, when it's unclear whether it created the comment: trying again reuses its key. */
  readonly unclear: CommentAttempt | null;
}

export interface RepliesState {
  /** Loaded replies, oldest first. */
  readonly items: readonly Comment[];
  readonly nextCursor: string | null;
  readonly loaded: boolean;
  readonly expanded: boolean;
  readonly status: 'idle' | 'loading' | 'done' | 'error';
  readonly error: ApiError | null;
  readonly requestId: number;
  /** Replies the person sent here, shown under the comment even while its thread is closed. */
  readonly added: readonly Comment[];
}

export type ThreadRequest = 'initial' | 'refresh' | 'older';

export interface ThreadState {
  /** Top-level comments, oldest first. */
  readonly comments: readonly Comment[];
  readonly olderCursor: string | null;
  /** Visible top-level comments, as the server counts them. */
  readonly total: number;
  readonly loaded: boolean;
  readonly request: ThreadRequest;
  readonly status: 'loading' | 'done' | 'error';
  readonly error: ApiError | null;
  /** Only the answer to this request is used. */
  readonly requestId: number;
  /** By top-level comment ID. */
  readonly replies: Readonly<Record<string, RepliesState>>;
  readonly pending: readonly PendingComment[];
}

export type ThreadAction =
  | { readonly type: 'start'; readonly request: ThreadRequest; readonly requestId: number }
  | { readonly type: 'page'; readonly requestId: number; readonly page: CommentsPage }
  | { readonly type: 'failed'; readonly requestId: number; readonly error: ApiError }
  /** The newest page, fetched in the background (on focus, every minute). */
  | { readonly type: 'checked'; readonly page: CommentsPage }
  | { readonly type: 'replies-start'; readonly parentId: string; readonly requestId: number }
  | { readonly type: 'replies-page'; readonly parentId: string; readonly requestId: number; readonly page: RepliesPage }
  | { readonly type: 'replies-failed'; readonly parentId: string; readonly requestId: number; readonly error: ApiError }
  | { readonly type: 'replies-hide'; readonly parentId: string }
  /** Opens a thread whose replies have loaded already. */
  | { readonly type: 'replies-show'; readonly parentId: string }
  | { readonly type: 'pending-added'; readonly pending: PendingComment }
  | { readonly type: 'pending-sent'; readonly localId: string; readonly comment: Comment }
  | { readonly type: 'pending-failed'; readonly localId: string; readonly failure: CommentFailure; readonly unclear: CommentAttempt | null }
  | { readonly type: 'pending-retry'; readonly localId: string }
  | { readonly type: 'pending-removed'; readonly localId: string }
  /** Edited, or its reactions changed. */
  | { readonly type: 'comment-updated'; readonly comment: Comment }
  | { readonly type: 'comment-removed'; readonly commentId: string };

export const initialThreadState: ThreadState = {
  comments: [],
  olderCursor: null,
  total: 0,
  loaded: false,
  request: 'initial',
  status: 'loading',
  error: null,
  requestId: 0,
  replies: {},
  pending: [],
};

const emptyReplies: RepliesState = { items: [], nextCursor: null, loaded: false, expanded: false, status: 'idle', error: null, requestId: 0, added: [] };

const has = (list: readonly Comment[], id: string) => list.some((comment) => comment.id === id);

function updateReplies(state: ThreadState, parentId: string, update: (replies: RepliesState) => RepliesState): ThreadState {
  return { ...state, replies: { ...state.replies, [parentId]: update(state.replies[parentId] ?? emptyReplies) } };
}

function updatePending(state: ThreadState, localId: string, update: (pending: PendingComment) => PendingComment): ThreadState {
  return { ...state, pending: state.pending.map((pending) => (pending.localId === localId ? update(pending) : pending)) };
}

function changeReplyCount(state: ThreadState, parentId: string, change: number): ThreadState {
  return {
    ...state,
    comments: state.comments.map((comment) => (comment.id === parentId ? { ...comment, replyCount: Math.max(0, comment.replyCount + change) } : comment)),
  };
}

export function canLoadOlder(state: ThreadState): boolean {
  return state.loaded && state.olderCursor !== null && !(state.status === 'loading' && state.request === 'older');
}

export function threadReducer(state: ThreadState, action: ThreadAction): ThreadState {
  switch (action.type) {
    case 'start':
      switch (action.request) {
        case 'initial':
          return { ...initialThreadState, pending: state.pending, requestId: action.requestId };
        case 'refresh':
          return { ...state, request: 'refresh', status: 'loading', error: null, requestId: action.requestId };
        case 'older':
          if (!canLoadOlder(state)) return state;
          return { ...state, request: 'older', status: 'loading', error: null, requestId: action.requestId };
      }
      break;
    case 'page': {
      if (action.requestId !== state.requestId) return state;
      const { page } = action;
      if (state.request === 'older') {
        const earlier = page.items.filter((comment) => !has(state.comments, comment.id));
        return { ...state, comments: [...earlier, ...state.comments], olderCursor: page.olderCursor, total: page.total, status: 'done', error: null };
      }
      // A first page or a reload: threads start closed again.
      return { ...state, comments: page.items, olderCursor: page.olderCursor, total: page.total, loaded: true, replies: {}, status: 'done', error: null };
    }
    case 'failed':
      return action.requestId === state.requestId ? { ...state, status: 'error', error: action.error } : state;
    case 'checked': {
      if (!state.loaded) return state;
      const fresh = new Map(action.page.items.map((comment) => [comment.id, comment]));
      const comments = state.comments.map((comment) => fresh.get(comment.id) ?? comment);
      const last = comments[comments.length - 1];
      // New comments go after the last one listed; older ones missing here belong to earlier pages.
      const added = action.page.items.filter((comment) => !has(comments, comment.id) && (last === undefined || isNewer(comment.id, last.id)));
      return { ...state, comments: [...comments, ...added], total: action.page.total };
    }
    case 'replies-start':
      return updateReplies(state, action.parentId, (replies) => ({ ...replies, expanded: true, status: 'loading', error: null, requestId: action.requestId }));
    case 'replies-page':
      return updateReplies(state, action.parentId, (replies) => {
        if (replies.requestId !== action.requestId) return replies;
        const items = replies.loaded ? [...replies.items, ...action.page.items.filter((reply) => !has(replies.items, reply.id))] : action.page.items;
        return { ...replies, items, nextCursor: action.page.nextCursor, loaded: true, expanded: true, status: 'done', error: null };
      });
    case 'replies-failed':
      return updateReplies(state, action.parentId, (replies) =>
        replies.requestId === action.requestId ? { ...replies, status: 'error', error: action.error } : replies,
      );
    case 'replies-hide':
      return updateReplies(state, action.parentId, (replies) => ({ ...replies, expanded: false }));
    case 'replies-show':
      return updateReplies(state, action.parentId, (replies) => (replies.loaded ? { ...replies, expanded: true } : replies));
    case 'pending-added':
      return { ...state, pending: [...state.pending, action.pending] };
    case 'pending-sent': {
      const { comment } = action;
      const rest = { ...state, pending: state.pending.filter((pending) => pending.localId !== action.localId) };
      if (comment.parentId === null) {
        if (has(rest.comments, comment.id)) return rest;
        return { ...rest, comments: [...rest.comments, comment], total: rest.total + 1 };
      }
      const replies = rest.replies[comment.parentId] ?? emptyReplies;
      if (has(replies.items, comment.id) || has(replies.added, comment.id)) return rest;
      const counted = changeReplyCount(rest, comment.parentId, 1);
      return updateReplies(counted, comment.parentId, (current) => ({ ...current, added: [...current.added, comment] }));
    }
    case 'pending-failed':
      return updatePending(state, action.localId, (pending) => ({ ...pending, status: 'failed', failure: action.failure, unclear: action.unclear }));
    case 'pending-retry':
      return updatePending(state, action.localId, (pending) => ({ ...pending, status: 'sending', failure: null }));
    case 'pending-removed':
      return { ...state, pending: state.pending.filter((pending) => pending.localId !== action.localId) };
    case 'comment-updated': {
      const { comment } = action;
      const replace = (list: readonly Comment[]) => (has(list, comment.id) ? list.map((existing) => (existing.id === comment.id ? comment : existing)) : list);
      const replies = Object.fromEntries(
        Object.entries(state.replies).map(([parentId, thread]) => [parentId, { ...thread, items: replace(thread.items), added: replace(thread.added) }]),
      );
      return { ...state, comments: replace(state.comments), replies };
    }
    case 'comment-removed': {
      const { commentId } = action;
      if (has(state.comments, commentId)) {
        const { [commentId]: _removed, ...replies } = state.replies;
        return { ...state, comments: state.comments.filter((comment) => comment.id !== commentId), total: Math.max(0, state.total - 1), replies };
      }
      const parentId = Object.keys(state.replies).find((id) => {
        const thread = state.replies[id];
        return thread !== undefined && (has(thread.items, commentId) || has(thread.added, commentId));
      });
      if (parentId === undefined) return state;
      const without = (list: readonly Comment[]) => list.filter((reply) => reply.id !== commentId);
      return updateReplies(changeReplyCount(state, parentId, -1), parentId, (thread) => ({ ...thread, items: without(thread.items), added: without(thread.added) }));
    }
  }
  return state;
}

/** How many comments a deletion takes from the post's count: a top-level comment takes its replies too. */
export function removedCommentCount(comment: Pick<Comment, 'parentId' | 'replyCount'>): number {
  return comment.parentId === null ? 1 + comment.replyCount : 1;
}

// The rows a thread shows

export type RepliesControl =
  | { readonly kind: 'show'; readonly label: string; readonly count: number }
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly error: ApiError | null }
  | { readonly kind: 'more'; readonly label: string }
  | { readonly kind: 'hide'; readonly label: string };

export type ThreadRow =
  | { readonly kind: 'earlier'; readonly key: string; readonly status: 'idle' | 'loading' | 'error'; readonly error: ApiError | null }
  | { readonly kind: 'comment'; readonly key: string; readonly comment: Comment }
  | { readonly kind: 'pending'; readonly key: string; readonly pending: PendingComment }
  | { readonly kind: 'replies'; readonly key: string; readonly parentId: string; readonly control: RepliesControl };

function repliesControl(parent: Comment, replies: RepliesState | undefined): RepliesControl | null {
  if (replies?.status === 'loading') return { kind: 'loading' };
  if (replies?.status === 'error') return { kind: 'error', error: replies.error };
  if (replies?.expanded === true) return replies.nextCursor !== null ? { kind: 'more', label: 'View more replies' } : { kind: 'hide', label: 'Hide replies' };
  const hidden = parent.replyCount - (replies?.added.length ?? 0);
  if (hidden <= 0) return null;
  return { kind: 'show', label: hidden === 1 ? 'View 1 reply' : `View ${hidden.toLocaleString('en-GB')} replies`, count: hidden };
}

function earlierRow(state: ThreadState): ThreadRow | null {
  const olderRequest = state.request === 'older';
  if (olderRequest && state.status === 'loading') return { kind: 'earlier', key: 'earlier', status: 'loading', error: null };
  if (olderRequest && state.status === 'error') return { kind: 'earlier', key: 'earlier', status: 'error', error: state.error };
  return state.loaded && state.olderCursor !== null ? { kind: 'earlier', key: 'earlier', status: 'idle', error: null } : null;
}

const pendingRow = (pending: PendingComment): ThreadRow => ({ kind: 'pending', key: `pending:${pending.localId}`, pending });

/** Rows for the list: earlier comments, then each comment with its replies, then comments being sent. */
export function threadRows(state: ThreadState): ThreadRow[] {
  const rows: ThreadRow[] = [];
  const earlier = earlierRow(state);
  if (earlier !== null) rows.push(earlier);
  const listed = new Set(state.comments.map((comment) => comment.id));
  for (const comment of state.comments) {
    rows.push({ kind: 'comment', key: comment.id, comment });
    const replies = state.replies[comment.id];
    const shown = replies === undefined ? [] : replies.expanded ? [...replies.items, ...replies.added.filter((reply) => !has(replies.items, reply.id))] : replies.added;
    for (const reply of shown) rows.push({ kind: 'comment', key: reply.id, comment: reply });
    for (const pending of state.pending) if (pending.draft.parentId === comment.id) rows.push(pendingRow(pending));
    const control = repliesControl(comment, replies);
    if (control !== null) rows.push({ kind: 'replies', key: `replies:${comment.id}`, parentId: comment.id, control });
  }
  // New comments, and replies whose comment isn't listed, so none goes missing.
  for (const pending of state.pending) if (pending.draft.parentId === null || !listed.has(pending.draft.parentId)) rows.push(pendingRow(pending));
  return rows;
}
