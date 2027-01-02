// A post's comments without React: top-level comments a page at a time (the newest page first,
// oldest first within it, "View earlier comments" above), replies under each comment on request,
// comments the person is sending, and changes to comments (edits, reactions, deletions). It ignores
// stale answers, as feeds do (feed.ts), and an answer to a request made before a change here can't
// undo it: changes are counted, and a comment changed since a request started keeps its state here.
// Pure, so it can be unit-tested in Node.

import { commentTombstone, type Comment, type CommentsPage, type ReactionSummary, type RepliesPage, type UserSummary } from '@beacon/core';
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
  /** The thread's change count when the current request for replies started. */
  readonly since: number;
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
  /** How many changes have been made here: edits, reactions, deletions and comments sent. */
  readonly changes: number;
  /** For each comment changed here, the change count just after its latest change. */
  readonly changedAt: Readonly<Record<string, number>>;
  /** The change count when the current request started. */
  readonly requestChanges: number;
}

export type ThreadAction =
  | { readonly type: 'start'; readonly request: ThreadRequest; readonly requestId: number }
  | { readonly type: 'page'; readonly requestId: number; readonly page: CommentsPage }
  | { readonly type: 'failed'; readonly requestId: number; readonly error: ApiError }
  /** The newest page, fetched in the background (on focus, every minute); `since` is the change count when it was requested. */
  | { readonly type: 'checked'; readonly page: CommentsPage; readonly since: number }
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
  | { readonly type: 'comment-removed'; readonly commentId: string }
  /**
   * A moderator removed it (Eltanin): it becomes its tombstone in place, replies and counts kept
   * (the lists count tombstones).
   */
  | { readonly type: 'comment-tombstoned'; readonly commentId: string }
  /** The realtime stream says a comment's reactions changed: the counts, not the reader's own. Not a change made here. */
  | { readonly type: 'comment-reactions'; readonly commentId: string; readonly counts: ReactionCounts; readonly total: number }
  /**
   * An open thread's replies fetched again, from the first (the realtime stream said they changed);
   * `since` is the change count when they were asked for.
   */
  | { readonly type: 'replies-refreshed'; readonly parentId: string; readonly items: readonly Comment[]; readonly nextCursor: string | null; readonly since: number };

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
  changes: 0,
  changedAt: {},
  requestChanges: 0,
};

const emptyReplies: RepliesState = { items: [], nextCursor: null, loaded: false, expanded: false, status: 'idle', error: null, requestId: 0, added: [], since: 0 };

const has = (list: readonly Comment[], id: string) => list.some((comment) => comment.id === id);

/** Counts a change here to these comments. */
function touch(state: ThreadState, ...ids: string[]): ThreadState {
  const changes = state.changes + 1;
  return { ...state, changes, changedAt: { ...state.changedAt, ...Object.fromEntries(ids.map((id) => [id, changes])) } };
}

const changedSince = (state: ThreadState, id: string, since: number) => (state.changedAt[id] ?? 0) > since;

/**
 * A page's comments as they are now: a comment changed here since the request started keeps its
 * state here (from `local`), and one deleted here since stays deleted.
 */
function asOfNow(state: ThreadState, items: readonly Comment[], since: number, local: readonly Comment[]): Comment[] {
  const here = new Map(local.map((comment) => [comment.id, comment]));
  return items.flatMap((comment) => {
    if (!changedSince(state, comment.id, since)) return [comment];
    const kept = here.get(comment.id);
    return kept === undefined ? [] : [kept];
  });
}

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
          return {
            ...initialThreadState,
            pending: state.pending,
            changes: state.changes,
            changedAt: state.changedAt,
            requestChanges: state.changes,
            requestId: action.requestId,
          };
        case 'refresh':
          return { ...state, request: 'refresh', status: 'loading', error: null, requestId: action.requestId, requestChanges: state.changes };
        case 'older':
          if (!canLoadOlder(state)) return state;
          return { ...state, request: 'older', status: 'loading', error: null, requestId: action.requestId, requestChanges: state.changes };
      }
      break;
    case 'page': {
      if (action.requestId !== state.requestId) return state;
      const { page } = action;
      const since = state.requestChanges;
      if (state.request === 'older') {
        const earlier = asOfNow(state, page.items, since, []).filter((comment) => !has(state.comments, comment.id));
        return { ...state, comments: [...earlier, ...state.comments], olderCursor: page.olderCursor, total: page.total, status: 'done', error: null };
      }
      // A first page or a reload: threads start closed again. Comments sent here meanwhile are newer
      // than anything on the page, which was asked for before they existed.
      const last = page.items[page.items.length - 1];
      const sent = state.comments.filter(
        (comment) => changedSince(state, comment.id, since) && !has(page.items, comment.id) && (last === undefined || isNewer(comment.id, last.id)),
      );
      const comments = [...asOfNow(state, page.items, since, state.comments), ...sent];
      return { ...state, comments, olderCursor: page.olderCursor, total: page.total, loaded: true, replies: {}, status: 'done', error: null };
    }
    case 'failed':
      return action.requestId === state.requestId ? { ...state, status: 'error', error: action.error } : state;
    case 'checked': {
      if (!state.loaded) return state;
      const fresh = new Map(action.page.items.filter((comment) => !changedSince(state, comment.id, action.since)).map((comment) => [comment.id, comment]));
      const comments = state.comments.map((comment) => fresh.get(comment.id) ?? comment);
      const last = comments[comments.length - 1];
      // New comments go after the last one listed; older ones missing here belong to earlier pages.
      const added = action.page.items.filter((comment) => fresh.has(comment.id) && !has(comments, comment.id) && (last === undefined || isNewer(comment.id, last.id)));
      return { ...state, comments: [...comments, ...added], total: action.page.total };
    }
    case 'replies-start':
      return updateReplies(state, action.parentId, (replies) => ({ ...replies, expanded: true, status: 'loading', error: null, requestId: action.requestId, since: state.changes }));
    case 'replies-page':
      return updateReplies(state, action.parentId, (replies) => {
        if (replies.requestId !== action.requestId) return replies;
        const fresh = asOfNow(state, action.page.items, replies.since, [...replies.items, ...replies.added]);
        const items = replies.loaded ? [...replies.items, ...fresh.filter((reply) => !has(replies.items, reply.id))] : fresh;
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
        return touch({ ...rest, comments: [...rest.comments, comment], total: rest.total + 1 }, comment.id);
      }
      const replies = rest.replies[comment.parentId] ?? emptyReplies;
      if (has(replies.items, comment.id) || has(replies.added, comment.id)) return rest;
      const counted = touch(changeReplyCount(rest, comment.parentId, 1), comment.id, comment.parentId);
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
      return touch({ ...state, comments: replace(state.comments), replies }, comment.id);
    }
    case 'comment-removed': {
      const { commentId } = action;
      if (has(state.comments, commentId)) {
        const { [commentId]: _removed, ...replies } = state.replies;
        return touch({ ...state, comments: state.comments.filter((comment) => comment.id !== commentId), total: Math.max(0, state.total - 1), replies }, commentId);
      }
      const parentId = Object.keys(state.replies).find((id) => {
        const thread = state.replies[id];
        return thread !== undefined && (has(thread.items, commentId) || has(thread.added, commentId));
      });
      if (parentId === undefined) return touch(state, commentId);
      const without = (list: readonly Comment[]) => list.filter((reply) => reply.id !== commentId);
      const removed = updateReplies(changeReplyCount(state, parentId, -1), parentId, (thread) => ({ ...thread, items: without(thread.items), added: without(thread.added) }));
      return touch(removed, commentId, parentId);
    }
    case 'comment-tombstoned': {
      const { commentId } = action;
      const tombstone = (list: readonly Comment[]) => (has(list, commentId) ? list.map((comment) => (comment.id === commentId ? commentTombstone(comment) : comment)) : list);
      const replies = Object.fromEntries(
        Object.entries(state.replies).map(([parentId, thread]) => [parentId, { ...thread, items: tombstone(thread.items), added: tombstone(thread.added) }]),
      );
      return touch({ ...state, comments: tombstone(state.comments), replies }, commentId);
    }
    case 'comment-reactions': {
      const { commentId, counts, total } = action;
      let changed = false;
      const patch = (list: readonly Comment[]) => {
        if (!list.some((comment) => comment.id === commentId && !hasCounts(comment.reactions, counts, total))) return list;
        changed = true;
        return list.map((comment) => (comment.id === commentId ? { ...comment, reactions: { ...comment.reactions, counts: { ...counts }, total } } : comment));
      };
      const comments = patch(state.comments);
      const replies = Object.fromEntries(Object.entries(state.replies).map(([parentId, thread]) => [parentId, { ...thread, items: patch(thread.items), added: patch(thread.added) }]));
      return changed ? { ...state, comments, replies } : state;
    }
    case 'replies-refreshed': {
      const thread = state.replies[action.parentId];
      if (thread === undefined || !thread.loaded || thread.status === 'loading') return state;
      const items = asOfNow(state, action.items, action.since, [...thread.items, ...thread.added]);
      return updateReplies(state, action.parentId, (replies) => ({ ...replies, items, nextCursor: action.nextCursor }));
    }
  }
  return state;
}

type ReactionCounts = ReactionSummary['counts'];

/** Whether `summary` has these counts. */
function hasCounts(summary: ReactionSummary, counts: ReactionCounts, total: number): boolean {
  return summary.total === total && (Object.keys(counts) as (keyof ReactionCounts)[]).every((type) => summary.counts[type] === counts[type]);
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
  /** `replyTo` names the author of the comment a reply is under; null for a comment. */
  | { readonly kind: 'comment'; readonly key: string; readonly comment: Comment; readonly replyTo: string | null }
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
    rows.push({ kind: 'comment', key: comment.id, comment, replyTo: null });
    const replies = state.replies[comment.id];
    const shown = replies === undefined ? [] : replies.expanded ? [...replies.items, ...replies.added.filter((reply) => !has(replies.items, reply.id))] : replies.added;
    for (const reply of shown) rows.push({ kind: 'comment', key: reply.id, comment: reply, replyTo: comment.author.displayName });
    for (const pending of state.pending) if (pending.draft.parentId === comment.id) rows.push(pendingRow(pending));
    const control = repliesControl(comment, replies);
    if (control !== null) rows.push({ kind: 'replies', key: `replies:${comment.id}`, parentId: comment.id, control });
  }
  // New comments, and replies whose comment isn't listed, so none goes missing.
  for (const pending of state.pending) if (pending.draft.parentId === null || !listed.has(pending.draft.parentId)) rows.push(pendingRow(pending));
  return rows;
}
