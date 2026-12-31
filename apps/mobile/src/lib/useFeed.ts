// Runs a feed (feed.ts) against React and the network: first page, pull to refresh, next pages,
// a check for new posts when the screen comes back into focus and every minute while it's shown
// (until realtime arrives in 0.0.5), the person's own changes from other screens, and, for the home
// feed, moving the "seen" marker once the newest post has been shown.

import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import { AppState } from 'react-native';
import type { ApiResult } from './api';
import { appEvents, feedActionFor, type FeedScope } from './events';
import {
  FEED_CHECK_INTERVAL_MS,
  canLoadMore,
  feedReducer,
  feedRows,
  initialFeedState,
  seenMarkerToSend,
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
}

export interface Feed {
  readonly state: FeedState;
  readonly rows: readonly FeedRow[];
  readonly refresh: () => void;
  readonly loadMore: () => void;
  readonly retry: () => void;
  /** Loads the first page again, e.g. after joining the group: a refresh once loaded. */
  readonly reload: () => void;
  /** Clears the posts and loads from scratch, e.g. after leaving the group, when they may be unreadable. */
  readonly restart: () => void;
  /** "New posts": shows what the last check found. */
  readonly showPending: () => void;
  /** Tells the feed which posts are on screen, so the home feed can move its marker. */
  readonly postsShown: (postIds: readonly string[]) => void;
}

export function useFeed({ scope, load, pinnedSection = false, markSeen, enabled = true }: UseFeedOptions): Feed {
  const [state, dispatch] = useReducer(feedReducer, pinnedSection, (pinned) => initialFeedState({ pinnedSection: pinned }));
  const requestCount = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  const checking = useRef<AbortController | null>(null);
  // The latest state for callbacks that outlive a render (timers, list callbacks).
  const latest = useRef(state);
  useEffect(() => {
    latest.current = state;
  }, [state]);

  /** One request at a time: a newer one cancels the older, and the reducer ignores stale answers. */
  const run = useCallback(
    async (request: FeedRequest, cursor: string | null) => {
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      const requestId = ++requestCount.current;
      dispatch({ type: 'start', request, requestId });
      const result = await load(cursor, controller.signal);
      if (result.ok) dispatch({ type: 'page', requestId, page: result.data });
      else if (result.error.kind !== 'aborted') dispatch({ type: 'failed', requestId, error: result.error });
    },
    [load],
  );

  useEffect(() => {
    if (enabled) run('initial', null);
    return () => {
      inFlight.current?.abort();
      checking.current?.abort();
    };
  }, [enabled, run]);

  /** A quiet first-page fetch: newer posts wait behind "New posts"; failures are ignored. */
  const check = useCallback(async () => {
    if (!enabled || !latest.current.loaded || latest.current.status === 'loading') return;
    checking.current?.abort();
    const controller = new AbortController();
    checking.current = controller;
    const result = await load(null, controller.signal);
    if (result.ok && !controller.signal.aborted) dispatch({ type: 'checked', page: result.data });
  }, [enabled, load]);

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
  const scopeKey = scope.kind === 'home' ? 'home' : scope.kind === 'group' ? `group:${scope.groupId}` : `tag:${scope.tag}`;
  const scopeRef = useRef(scope);
  useEffect(() => {
    scopeRef.current = scope;
  });
  useEffect(
    () =>
      appEvents.subscribe((event) => {
        const action = feedActionFor(scopeRef.current, event);
        if (action !== null) dispatch(action);
      }),
    [scopeKey],
  );

  const sent = useRef<string | null>(null);
  const postsShown = useCallback(
    (postIds: readonly string[]) => {
      if (markSeen === undefined) return;
      const newest = latest.current.items[0]?.id ?? null;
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
    reload: useCallback(() => run(latest.current.loaded ? 'refresh' : 'initial', null), [run]),
    restart: useCallback(() => {
      // A background check still running saw the old posts.
      checking.current?.abort();
      run('initial', null);
    }, [run]),
    showPending: useCallback(() => {
      // A next page still loading belongs to the old list.
      inFlight.current?.abort();
      dispatch({ type: 'show-pending', requestId: ++requestCount.current });
    }, []),
    postsShown,
  };
}
