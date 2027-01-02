// Runs a post's comments (thread.ts) against React and the network: the newest page, earlier pages,
// replies, sending comments optimistically (each with its own Idempotency-Key, reused only to retry
// the same comment after an unclear failure), edits and deletions. Others' comments arrive as the
// realtime stream says they're written, edited or deleted (new ones at the end, open threads too),
// with their reaction counts. The newest page is also checked when the screen comes back into view,
// when the app returns to the foreground, and every minute (every five while the stream is live).

import type { Comment, CommentsPage, UserSummary } from '@beacon/core';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { isProblem, type ApiClient, type ApiError } from '../api';
import { createComment, deleteComment, editComment, listComments, listReplies } from '../engagementApi';
import { FEED_CHECK_INTERVAL_MS } from '../feed';
import { newIdempotencyKey } from '../idempotency';
import { RESYNC_FRESH_MS, useLivePollInterval, useLiveSignal } from '../live/context';
import { localChangeKeys, localChanges } from '../live/localChanges';
import { threadLookups } from '../live/screens';
import type { NewComment } from './commentDraft';
import { commentFailure, sendComment, type CommentAttempt, type CommentDraft } from './commentSubmission';
import { initialThreadState, removedCommentCount, threadReducer, threadRows, type ThreadAction, type ThreadRequest, type ThreadRow, type ThreadState } from './thread';

export interface UseCommentThreadOptions {
  readonly api: ApiClient;
  readonly postId: string;
  /** The signed-in person, shown as the author of comments being sent. */
  readonly self: UserSummary | null;
  /** The post's comment count changed by `delta`: a comment was added, or deleted with its replies. */
  readonly onCountChange: (delta: number) => void;
}

export type ActionResult = { readonly ok: true } | { readonly ok: false; readonly error: ApiError };

export interface CommentThread {
  readonly state: ThreadState;
  readonly rows: readonly ThreadRow[];
  readonly refresh: () => void;
  readonly loadOlder: () => void;
  /** Tries the first page, or earlier comments, again. */
  readonly retry: () => void;
  readonly showReplies: (parentId: string) => void;
  readonly moreReplies: (parentId: string) => void;
  readonly hideReplies: (parentId: string) => void;
  readonly send: (comment: NewComment) => void;
  readonly retrySend: (localId: string) => void;
  readonly discard: (localId: string) => void;
  /** A comment changed here, such as its reactions. */
  readonly update: (comment: Comment) => void;
  readonly saveEdit: (commentId: string, body: string) => Promise<ActionResult>;
  readonly remove: (comment: Comment) => Promise<ActionResult>;
}

/** The most pages fetched in one go to bring an edited comment or an open thread up to date. */
const MAX_PAGES_BACK = 5;

/** Someone not yet confirmed by the server: comments being sent still need an author. */
const UNKNOWN_AUTHOR: UserSummary = { id: '', displayName: 'You', jobTitle: null, department: null, photo: null };

let localIds = 0;

export function useCommentThread({ api, postId, self, onCountChange }: UseCommentThreadOptions): CommentThread {
  const [state, setState] = useState(initialThreadState);
  const latest = useRef(state);
  const requests = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  const checking = useRef<AbortController | null>(null);
  const counted = useRef(onCountChange);
  useEffect(() => {
    counted.current = onCountChange;
  });
  // When the last request for the newest comments began, so `resync` right after one doesn't ask again.
  const lastFetch = useRef(0);
  // Live changes made while a request is out: made again once it answers, as its copy may be older.
  const collectors = useRef(new Set<ThreadAction[]>());
  const collect = useCallback(() => {
    const during: ThreadAction[] = [];
    collectors.current.add(during);
    return () => {
      collectors.current.delete(during);
      return during;
    };
  }, []);

  const dispatch = useCallback((action: ThreadAction): boolean => {
    const next = threadReducer(latest.current, action);
    if (next === latest.current) return false;
    latest.current = next;
    setState(next);
    return true;
  }, []);

  // A look at the newest comments that earlier comments loading got in the way of: made once they've
  // come. Edited comments still to be looked for stay here until a look has found them.
  const lookWanted = useRef(false);
  const editedWanted = useRef(new Set<string>());
  const lookAgainLater = useRef<() => void>(() => undefined);

  const run = useCallback(
    async (request: ThreadRequest) => {
      const requestId = ++requests.current;
      const before = request === 'older' ? latest.current.olderCursor : null;
      if (!dispatch({ type: 'start', request, requestId })) return;
      inFlight.current?.abort();
      // A look still out would answer with the thread as it was. The newest page answers for it;
      // earlier comments don't, so it's made again once they've come.
      if (request !== 'older') {
        lookWanted.current = false;
        editedWanted.current.clear();
      } else if (checking.current !== null && !checking.current.signal.aborted) lookWanted.current = true;
      checking.current?.abort();
      checking.current = null;
      const controller = new AbortController();
      inFlight.current = controller;
      if (request !== 'older') lastFetch.current = Date.now();
      const finish = collect();
      const result = await listComments(api, postId, { before }, controller.signal);
      const during = finish();
      if (result.ok) {
        if (dispatch({ type: 'page', requestId, page: result.data })) for (const action of during) dispatch(action);
      } else if (result.error.kind !== 'aborted') dispatch({ type: 'failed', requestId, error: result.error });
      if (request === 'older' && lookWanted.current && !controller.signal.aborted) {
        lookWanted.current = false;
        lookAgainLater.current();
      }
    },
    [api, postId, dispatch, collect],
  );

  // Requests for replies, by comment: a newer one replaces the older, and all stop with the screen.
  const replyRequests = useRef(new Map<string, AbortController>());

  useEffect(() => {
    run('initial');
    const replying = replyRequests.current;
    return () => {
      inFlight.current?.abort();
      checking.current?.abort();
      for (const controller of replying.values()) controller.abort();
      replying.clear();
    };
  }, [run]);

  /**
   * The newest page, fetched quietly: new and edited comments come in, nothing on screen moves. With
   * `edited`, earlier pages too, back to those comments (a few pages at most).
   */
  const lookAgain = useCallback(
    async (edited: readonly string[] = []) => {
      for (const id of edited) editedWanted.current.add(id);
      if (!latest.current.loaded) return;
      if (latest.current.status === 'loading') {
        // The newest page loading answers for it; earlier comments don't.
        if (latest.current.request === 'older') lookWanted.current = true;
        return;
      }
      checking.current?.abort();
      const controller = new AbortController();
      checking.current = controller;
      // Changes made here while it's out aren't undone by its answer.
      const since = latest.current.changes;
      lastFetch.current = Date.now();
      const finish = collect();
      const looking = [...editedWanted.current];
      const wanted = new Set(looking);
      const pages: CommentsPage[] = [];
      let before: string | null = null;
      while (pages.length < MAX_PAGES_BACK) {
        const result = await listComments(api, postId, before === null ? {} : { before }, controller.signal);
        if (controller.signal.aborted || !result.ok) {
          finish();
          if (checking.current === controller) checking.current = null;
          return;
        }
        pages.push(result.data);
        for (const item of result.data.items) wanted.delete(item.id);
        if (wanted.size === 0 || result.data.olderCursor === null) break;
        before = result.data.olderCursor;
      }
      if (checking.current === controller) checking.current = null;
      const during = finish();
      const newest = pages[0];
      if (newest === undefined) return;
      // Looked for: found, or further back than a look goes.
      for (const id of looking) editedWanted.current.delete(id);
      // Oldest first, as a page lists them.
      const items = [...pages].reverse().flatMap((fetched) => fetched.items);
      dispatch({ type: 'checked', page: { items, olderCursor: pages[pages.length - 1]?.olderCursor ?? null, total: newest.total }, since });
      for (const action of during) dispatch(action);
    },
    [api, postId, dispatch, collect],
  );
  useEffect(() => {
    lookAgainLater.current = () => void lookAgain();
  });
  const check = useCallback(() => lookAgain(), [lookAgain]);

  const focusedBefore = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (focusedBefore.current) check();
      focusedBefore.current = true;
      const subscription = AppState.addEventListener('change', (next) => {
        if (next === 'active') check();
      });
      return () => {
        subscription.remove();
        checking.current?.abort();
      };
    }, [check]),
  );

  // Every minute while on screen and in the foreground, or every five while the stream is live.
  const pollMs = useLivePollInterval(FEED_CHECK_INTERVAL_MS);
  useFocusEffect(
    useCallback(() => {
      const timer = setInterval(() => {
        if (AppState.currentState === 'active') check();
      }, pollMs);
      return () => clearInterval(timer);
    }, [check, pollMs]),
  );

  const replyCount = useRef(0);
  const loadReplies = useCallback(
    async (parentId: string, cursor: string | null) => {
      const requestId = ++replyCount.current;
      dispatch({ type: 'replies-start', parentId, requestId });
      replyRequests.current.get(parentId)?.abort();
      const controller = new AbortController();
      replyRequests.current.set(parentId, controller);
      const result = await listReplies(api, parentId, { cursor }, controller.signal);
      if (replyRequests.current.get(parentId) === controller) replyRequests.current.delete(parentId);
      if (result.ok) dispatch({ type: 'replies-page', parentId, requestId, page: result.data });
      else if (result.error.kind !== 'aborted') dispatch({ type: 'replies-failed', parentId, requestId, error: result.error });
    },
    [api, dispatch],
  );

  /**
   * An open thread's replies fetched again from the first, as far as they were loaded (to the end if
   * they all were, so new replies show), in the background. A request for the thread already on its
   * way is left to finish, and one made meanwhile takes over.
   */
  const refreshReplies = useCallback(
    async (parentId: string) => {
      const thread = latest.current.replies[parentId];
      if (thread?.loaded !== true || replyRequests.current.has(parentId)) return;
      const controller = new AbortController();
      replyRequests.current.set(parentId, controller);
      const since = latest.current.changes;
      const loadedCount = thread.items.length;
      const toTheEnd = thread.nextCursor === null;
      const finish = collect();
      const items: Comment[] = [];
      let cursor: string | null = null;
      let pages = 0;
      let failed = false;
      do {
        const result = await listReplies(api, parentId, { cursor }, controller.signal);
        if (controller.signal.aborted || !result.ok) {
          failed = true;
          break;
        }
        items.push(...result.data.items);
        cursor = result.data.nextCursor;
        pages += 1;
      } while (cursor !== null && (toTheEnd || items.length < loadedCount) && pages < MAX_PAGES_BACK);
      if (replyRequests.current.get(parentId) === controller) replyRequests.current.delete(parentId);
      const during = finish();
      if (failed) return;
      dispatch({ type: 'replies-refreshed', parentId, items, nextCursor: cursor, since });
      for (const action of during) dispatch(action);
    },
    [api, dispatch, collect],
  );

  // Others' comments, as the realtime stream tells them (after the routing's spread wait).
  useLiveSignal((signal) => {
    switch (signal.type) {
      case 'comments-changed': {
        if (signal.postId !== postId) return;
        const { newest, edited, threads } = threadLookups(latest.current, signal.changes);
        if (newest || edited.length > 0) void lookAgain(edited);
        for (const parentId of threads) void refreshReplies(parentId);
        return;
      }
      case 'comment-deleted':
        // The same deletion twice changes nothing more. A moderator's removal leaves a tombstone.
        if (signal.postId !== postId) return;
        dispatch({ type: signal.removedByModerator ? 'comment-tombstoned' : 'comment-removed', commentId: signal.commentId });
        return;
      case 'comment-reactions': {
        if (signal.postId !== postId) return;
        const action: ThreadAction = { type: 'comment-reactions', commentId: signal.commentId, counts: signal.counts, total: signal.total };
        for (const during of collectors.current) during.push(action);
        dispatch(action);
        return;
      }
      case 'resync': {
        // Back in the foreground, the newest comments were just asked for.
        if (Date.now() - lastFetch.current < RESYNC_FRESH_MS) return;
        // Back to the oldest comment loaded (a few pages at most), so edits and counts there catch up.
        const oldest = latest.current.comments[0];
        void lookAgain(oldest === undefined ? [] : [oldest.id]);
        for (const [parentId, thread] of Object.entries(latest.current.replies)) if (thread.expanded) void refreshReplies(parentId);
        return;
      }
      default:
        return;
    }
  });

  const attempt = useCallback(
    async (localId: string, draft: CommentDraft, unclear: CommentAttempt | null) => {
      // The post's comment count is this comment's to change until it's settled (see live/routing.ts).
      const settled = localChanges.begin(localChangeKeys.comments(draft.postId));
      try {
        const outcome = await sendComment(
          (toSend, key) => createComment(api, toSend.postId, { body: toSend.body, parentId: toSend.parentId }, key),
          draft,
          unclear,
          newIdempotencyKey,
        );
        if (outcome.result.ok) {
          dispatch({ type: 'pending-sent', localId, comment: outcome.result.data });
          // Background checks bring comments into the thread but never change the post's count.
          counted.current(1);
          return;
        }
        dispatch({ type: 'pending-failed', localId, failure: commentFailure(outcome.result.error, draft.body), unclear: outcome.unclear });
      } finally {
        settled();
      }
    },
    [api, dispatch],
  );

  const send = useCallback(
    (comment: NewComment) => {
      const localId = `local-${++localIds}`;
      const draft: CommentDraft = { postId, body: comment.body, parentId: comment.replyTo?.parentId ?? null };
      dispatch({
        type: 'pending-added',
        pending: {
          localId,
          draft,
          segments: comment.segments,
          replyTo: comment.replyTo,
          author: self ?? UNKNOWN_AUTHOR,
          createdAt: new Date().toISOString(),
          status: 'sending',
          failure: null,
          // A comment put back in the bar after a try that may have created it reuses that try's key.
          unclear: comment.unclear,
        },
      });
      attempt(localId, draft, comment.unclear);
    },
    [postId, self, dispatch, attempt],
  );

  const retrySend = useCallback(
    (localId: string) => {
      const pending = latest.current.pending.find((item) => item.localId === localId);
      if (pending === undefined || pending.status !== 'failed') return;
      dispatch({ type: 'pending-retry', localId });
      attempt(localId, pending.draft, pending.unclear);
    },
    [dispatch, attempt],
  );

  const saveEdit = useCallback(
    async (commentId: string, body: string): Promise<ActionResult> => {
      const result = await editComment(api, commentId, body);
      if (!result.ok) return { ok: false, error: result.error };
      dispatch({ type: 'comment-updated', comment: result.data });
      return { ok: true };
    },
    [api, dispatch],
  );

  const remove = useCallback(
    async (comment: Comment): Promise<ActionResult> => {
      // The deletion takes the comment away and counts it itself (see live/routing.ts).
      const settledCount = localChanges.begin(localChangeKeys.comments(comment.postId));
      const settledDeletion = localChanges.begin(localChangeKeys.deletingComment(comment.id));
      try {
        const result = await deleteComment(api, comment.id);
        // Already gone counts as done.
        if (!result.ok && !isProblem(result.error, 'not_found')) return { ok: false, error: result.error };
        dispatch({ type: 'comment-removed', commentId: comment.id });
        counted.current(-removedCommentCount(comment));
        return { ok: true };
      } finally {
        settledDeletion();
        settledCount();
      }
    },
    [api, dispatch],
  );

  const rows = useMemo(() => threadRows(state), [state]);

  return {
    state,
    rows,
    refresh: useCallback(() => {
      run('refresh');
    }, [run]),
    loadOlder: useCallback(() => {
      run('older');
    }, [run]),
    retry: useCallback(() => {
      run(latest.current.loaded ? (latest.current.request === 'older' ? 'older' : 'refresh') : 'initial');
    }, [run]),
    showReplies: useCallback(
      (parentId: string) => {
        const replies = latest.current.replies[parentId];
        if (replies?.loaded === true) dispatch({ type: 'replies-show', parentId });
        else loadReplies(parentId, null);
      },
      [dispatch, loadReplies],
    ),
    moreReplies: useCallback(
      (parentId: string) => {
        const replies = latest.current.replies[parentId];
        loadReplies(parentId, replies?.loaded === true ? replies.nextCursor : null);
      },
      [loadReplies],
    ),
    hideReplies: useCallback(
      (parentId: string) => {
        dispatch({ type: 'replies-hide', parentId });
      },
      [dispatch],
    ),
    send,
    retrySend,
    discard: useCallback(
      (localId: string) => {
        dispatch({ type: 'pending-removed', localId });
      },
      [dispatch],
    ),
    update: useCallback(
      (comment: Comment) => {
        dispatch({ type: 'comment-updated', comment });
      },
      [dispatch],
    ),
    saveEdit,
    remove,
  };
}
