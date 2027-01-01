// Runs a feed (feed.ts) against React and the network: first page, pull to refresh, next pages,
// a check for new posts when the screen comes back into focus and every minute while it's shown
// (until realtime arrives in 0.0.5), the person's own changes from other screens, and, for the home
// feed, moving the "seen" marker once the newest post has been shown.

import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type { ApiResult } from './api';
import { appEvents, feedActionFor, type FeedScope } from './events';
import {
  FEED_CHECK_INTERVAL_MS,
  canLoadMore,
  feedReducer,
  feedRows,
  initialFeedState,
  isUnreadable,
  seenMarkerToSend,
  type FeedAction,
  type FeedPageData,
  type FeedRequest,
  type FeedRow,
  type FeedState,
} from './feed';

export interface UseFeedOptions {
  readonly scope: FeedScope;
  /** Loads a page; a null cursor is the first page. Keep it stable (useCallback). */
  readonly load: (cursor: string | null, signal: AbortSignal) => Promise<ApiResult<FeedPageData>>;
  readonly pinnedSection?: boolean;
  /** Home feed: sends `POST /feed/seen`. */
  readonly markSeen?: (postId: string) => void;
  /** False while the feed can't be read yet (a group the person hasn't joined), so nothing loads. */
  readonly enabled?: boolean;
  /**
   * Called when a background check finds the feed can no longer be read (it then starts again), so
   * the screen can update the rest: a group screen reloads the group for its header.
   */
  readonly onUnreadable?: () => void;
  /**
   * Whether to check for new posts in the background (on focus, every minute). Off for Saved, which
   * is in saving order, not post order, so the checks can't tell what's new: it's loaded when
   * opened and pulled.
   */
  readonly backgroundChecks?: boolean;
}

export interface Feed {
  readonly state: FeedState;
  readonly rows: readonly FeedRow[];
  readonly refresh: () => void;
  readonly loadMore: () => void;
  readonly retry: () => void;
  /** Loads the first page again (a refresh once loaded), unless one is already loading. */
  readonly reload: () => void;
  /** "New posts": shows what the last check found. */
  readonly showPending: () => void;
  /** Tells the feed which posts are on screen, so the home feed can move its marker. */
  readonly postsShown: (postIds: readonly string[]) => void;
}

export function useFeed({ scope, load, pinnedSection = false, markSeen, enabled = true, onUnreadable, backgroundChecks = true }: UseFeedOptions): Feed {
  const [state, setState] = useState(() => initialFeedState({ pinnedSection }));
  const requestCount = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  const checking = useRef<AbortController | null>(null);
  // The feed as of the last action, ahead of the next render, so calls made in the same moment (two
  // "load more" calls, a refresh and the end of the list) see each other's changes.
  const latest = useRef(state);

  /** Applies an action; false when it changed nothing (a next page while one is loading). */
  const dispatch = useCallback((action: FeedAction): boolean => {
    const next = feedReducer(latest.current, action);
    if (next === latest.current) return false;
    latest.current = next;
    setState(next);
    return true;
  }, []);

  /**
   * One request at a time: a newer one cancels the older, and the reducer ignores stale answers. A
   * request the feed turns down (a next page while one is loading) leaves the one in flight alone.
   */
  const run = useCallback(
    async (request: FeedRequest, cursor: string | null) => {
      const requestId = requestCount.current + 1;
      if (!dispatch({ type: 'start', request, requestId })) return;
      requestCount.current = requestId;
      inFlight.current?.abort();
      // A check still running would answer with the feed as it was before this request.
      checking.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      const result = await load(cursor, controller.signal);
      if (result.ok) dispatch({ type: 'page', requestId, page: result.data });
      else if (result.error.kind !== 'aborted') dispatch({ type: 'failed', requestId, error: result.error });
    },
    [dispatch, load],
  );

  useEffect(() => {
    if (enabled) run('initial', null);
    return () => {
      inFlight.current?.abort();
      checking.current?.abort();
    };
  }, [enabled, run]);

  const unreadable = useRef(onUnreadable);
  useEffect(() => {
    unreadable.current = onUnreadable;
  });

  /**
   * A quiet first-page fetch: newer posts wait behind "New posts", and most failures are ignored.
   * A feed that can no longer be read starts again, which empties it and says why, and the screen
   * hears about it.
   */
  const check = useCallback(async () => {
    if (!enabled || !backgroundChecks || !latest.current.loaded || latest.current.status === 'loading') return;
    checking.current?.abort();
    const controller = new AbortController();
    checking.current = controller;
    const result = await load(null, controller.signal);
    if (controller.signal.aborted) return;
    if (result.ok) dispatch({ type: 'checked', page: result.data });
    else if (isUnreadable(result.error)) {
      run('initial', null);
      unreadable.current?.();
    }
  }, [dispatch, enabled, backgroundChecks, load, run]);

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

  // Changes the person makes elsewhere: new, edited, pinned and deleted posts, left groups.
  const scopeKey = scope.kind === 'group' ? `group:${scope.groupId}` : scope.kind === 'hashtag' ? `tag:${scope.tag}` : scope.kind;
  const scopeRef = useRef(scope);
  useEffect(() => {
    scopeRef.current = scope;
  });
  useEffect(
    () =>
      appEvents.subscribe((event) => {
        const action = feedActionFor(scopeRef.current, event);
        if (action === null) return;
        // A check still running saw the posts from before this change, and would bring them back.
        checking.current?.abort();
        dispatch(action);
      }),
    [dispatch, scopeKey],
  );

  const sent = useRef<string | null>(null);
  const postsShown = useCallback(
    (postIds: readonly string[]) => {
      if (markSeen === undefined) return;
      // Not the person's own new post on top: posts written just before it may not have loaded.
      const newest = latest.current.newestFetchedId;
      if (newest === null || !postIds.includes(newest)) return;
      const marker = seenMarkerToSend(newest, sent.current, latest.current.seenPostId);
      if (marker === null) return;
      sent.current = marker;
      markSeen(marker);
    },
    [markSeen],
  );

  const rows = useMemo(() => feedRows(state), [state]);

  return {
    state,
    rows,
    refresh: useCallback(() => run('refresh', null), [run]),
    loadMore: useCallback(() => {
      if (canLoadMore(latest.current)) run('load-more', latest.current.nextCursor);
    }, [run]),
    retry: useCallback(() => {
      const current = latest.current;
      if (current.request === 'load-more') run('load-more', current.nextCursor);
      else run(current.loaded ? 'refresh' : 'initial', null);
    }, [run]),
    reload: useCallback(() => {
      const current = latest.current;
      if (current.status === 'loading' && current.request !== 'load-more') return;
      run(current.loaded ? 'refresh' : 'initial', null);
    }, [run]),
    showPending: useCallback(() => {
      const requestId = requestCount.current + 1;
      if (!dispatch({ type: 'show-pending', requestId })) return;
      requestCount.current = requestId;
      // A next page still loading belongs to the old list.
      inFlight.current?.abort();
    }, [dispatch]),
    postsShown,
  };
}
