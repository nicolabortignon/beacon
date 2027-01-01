// Runs a post's comments (thread.ts) against React and the network: the newest page, earlier pages,
// replies, sending comments optimistically (each with its own Idempotency-Key, reused only to retry
// the same comment after an unclear failure), edits and deletions. Until realtime (0.0.5) the newest
// page is checked again when the screen comes back into view, when the app returns to the
// foreground, and every minute.

import type { Comment, UserSummary } from '@beacon/core';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { isProblem, type ApiClient, type ApiError } from '../api';
import { createComment, deleteComment, editComment, listComments, listReplies } from '../engagementApi';
import { FEED_CHECK_INTERVAL_MS } from '../feed';
import { newIdempotencyKey } from '../idempotency';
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

/** Someone not yet confirmed by the server: comments being sent still need an author. */
const UNKNOWN_AUTHOR: UserSummary = { id: '', displayName: 'You', jobTitle: null, department: null };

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

  const dispatch = useCallback((action: ThreadAction): boolean => {
    const next = threadReducer(latest.current, action);
    if (next === latest.current) return false;
    latest.current = next;
    setState(next);
    return true;
  }, []);

  const run = useCallback(
    async (request: ThreadRequest) => {
      const requestId = ++requests.current;
      const before = request === 'older' ? latest.current.olderCursor : null;
      if (!dispatch({ type: 'start', request, requestId })) return;
      inFlight.current?.abort();
      checking.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      const result = await listComments(api, postId, { before }, controller.signal);
      if (result.ok) dispatch({ type: 'page', requestId, page: result.data });
      else if (result.error.kind !== 'aborted') dispatch({ type: 'failed', requestId, error: result.error });
    },
    [api, postId, dispatch],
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

  /** The newest page, fetched quietly: new and edited comments come in, nothing on screen moves. */
  const check = useCallback(async () => {
    if (!latest.current.loaded || latest.current.status === 'loading') return;
    checking.current?.abort();
    const controller = new AbortController();
    checking.current = controller;
    // Changes made here while it's out aren't undone by its answer.
    const since = latest.current.changes;
    const result = await listComments(api, postId, {}, controller.signal);
    if (!controller.signal.aborted && result.ok) dispatch({ type: 'checked', page: result.data, since });
  }, [api, postId, dispatch]);

  const focusedBefore = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (focusedBefore.current) check();
      focusedBefore.current = true;
      const timer = setInterval(() => {
        if (AppState.currentState === 'active') check();
      }, FEED_CHECK_INTERVAL_MS);
      const subscription = AppState.addEventListener('change', (next) => {
        if (next === 'active') check();
      });
      return () => {
        clearInterval(timer);
        subscription.remove();
        checking.current?.abort();
      };
    }, [check]),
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

  const attempt = useCallback(
    async (localId: string, draft: CommentDraft, unclear: CommentAttempt | null) => {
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
      const result = await deleteComment(api, comment.id);
      // Already gone counts as done.
      if (!result.ok && !isProblem(result.error, 'not_found')) return { ok: false, error: result.error };
      dispatch({ type: 'comment-removed', commentId: comment.id });
      counted.current(-removedCommentCount(comment));
      return { ok: true };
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
