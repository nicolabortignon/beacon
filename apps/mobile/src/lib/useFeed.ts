// Runs a feed (feed.ts) against React and the network: first page, pull to refresh, next pages,
// a check for new posts when the screen comes back into focus, when the realtime stream says a post
// it may list was written, and every minute while it's shown (every five while the stream is live);
// the person's own changes from other screens; others' changes as the stream tells them (counts,
// edits, deletions); and, for the home feed, moving the "seen" marker once the newest post has been
// shown.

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
  firstNewPostId,
  initialFeedState,
  isUnreadable,
  seenMarkerToSend,
  type FeedAction,
  type FeedPageData,
  type FeedRequest,
  type FeedRow,
  type FeedState,
} from './feed';
import { RESYNC_FRESH_MS, useLivePollInterval, useLiveSignal } from './live/context';
import { feedLiveStep } from './live/screens';
import { postHolders } from './live/signals';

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
  /**
   * The reader is an organisation owner or admin, who reads every group (Peacock): a group they leave
   * keeps its posts in hashtag feeds and Saved (see `FeedReader`).
   */
  readonly readsEveryGroup?: boolean;
}

export interface Feed {
  readonly state: FeedState;
  readonly rows: readonly FeedRow[];
  readonly refresh: () => void;
  readonly loadMore: () => void;
  readonly retry: () => void;
  /** Loads the first page again (a refresh once loaded), unless one is already loading. */
  readonly reload: () => void;
  /**
   * "N new posts": shows what the last check found, and has screen readers move to the first new
   * post. Returns that post's ID, or null when there's none to move to.
   */
  readonly showPending: () => string | null;
  /** The post screen readers should move to, after "N new posts", for a moment; null otherwise. */
  readonly focusPostId: string | null;
  /** The post took focus (or couldn't): `focusPostId` goes back to null. */
  readonly tookFocus: () => void;
  /**
   * True once for each burst of new posts (until they're shown or dropped), for reading the notice
   * out once however often it's drawn again.
   */
  readonly claimNoticeAnnouncement: () => boolean;
  /** Tells the feed which posts are on screen, so the home feed can move its marker. */
  readonly postsShown: (postIds: readonly string[]) => void;
}

/** How long screen readers' move to the first new post waits for its card before giving up. */
export const FOCUS_TARGET_MS = 3_000;

export function useFeed({ scope, load, pinnedSection = false, markSeen, enabled = true, onUnreadable, backgroundChecks = true, readsEveryGroup = false }: UseFeedOptions): Feed {
  const [state, setState] = useState(() => initialFeedState({ pinnedSection }));
  const requestCount = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  const checking = useRef<AbortController | null>(null);
  // The feed as of the last action, ahead of the next render, so calls made in the same moment (two
  // "load more" calls, a refresh and the end of the list) see each other's changes.
  const latest = useRef(state);
  // When the last request began, so `resync` right after one doesn't ask again.
  const lastFetch = useRef(0);
  // Live changes made while a request is out: made again once it answers, as its copy may be older.
  const collectors = useRef(new Set<FeedAction[]>());
  const collect = useCallback(() => {
    const during: FeedAction[] = [];
    collectors.current.add(during);
    return () => {
      collectors.current.delete(during);
      return during;
    };
  }, []);

  // Whether the notice has been read out for the posts now waiting behind it.
  const noticeAnnounced = useRef(false);
  // A check for new posts that a next page got in the way of: made once that page has come.
  const checkWanted = useRef(false);
  const checkAgain = useRef<() => void>(() => undefined);

  /** Applies an action; false when it changed nothing (a next page while one is loading). */
  const dispatch = useCallback((action: FeedAction): boolean => {
    const next = feedReducer(latest.current, action);
    if (next === latest.current) return false;
    latest.current = next;
    if (next.pending === null) noticeAnnounced.current = false;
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
      // A check still running would answer with the feed as it was before this request. A first
      // page answers for it; a next page doesn't, so the check is made once that has come.
      if (request !== 'load-more') checkWanted.current = false;
      else if (checking.current !== null && !checking.current.signal.aborted) checkWanted.current = true;
      checking.current?.abort();
      checking.current = null;
      const controller = new AbortController();
      inFlight.current = controller;
      // What resync would ask for again is the first page.
      if (request !== 'load-more') lastFetch.current = Date.now();
      const finish = collect();
      const result = await load(cursor, controller.signal);
      const during = finish();
      if (result.ok) {
        if (dispatch({ type: 'page', requestId, page: result.data })) for (const action of during) dispatch(action);
      } else if (result.error.kind !== 'aborted') dispatch({ type: 'failed', requestId, error: result.error });
      if (request === 'load-more' && checkWanted.current && !controller.signal.aborted) {
        checkWanted.current = false;
        checkAgain.current();
      }
    },
    [dispatch, load, collect],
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
    if (!enabled || !backgroundChecks || !latest.current.loaded) return;
    if (latest.current.status === 'loading') {
      // A first page loading answers for it; a next page doesn't.
      if (latest.current.request === 'load-more') checkWanted.current = true;
      return;
    }
    checking.current?.abort();
    const controller = new AbortController();
    checking.current = controller;
    lastFetch.current = Date.now();
    const finish = collect();
    const result = await load(null, controller.signal);
    const during = finish();
    if (checking.current === controller) checking.current = null;
    if (controller.signal.aborted) return;
    if (result.ok) {
      dispatch({ type: 'checked', page: result.data });
      for (const action of during) dispatch(action);
    } else if (isUnreadable(result.error)) {
      run('initial', null);
      unreadable.current?.();
    }
  }, [dispatch, enabled, backgroundChecks, load, run, collect]);
  useEffect(() => {
    checkAgain.current = () => void check();
  });

  const focusedBefore = useRef(false);
  const focused = useRef(false);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      if (focusedBefore.current) check();
      focusedBefore.current = true;
      const subscription = AppState.addEventListener('change', (next) => {
        if (next === 'active') check();
      });
      return () => {
        focused.current = false;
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

  // Changes the person makes elsewhere: new, edited, pinned and deleted posts, left groups.
  const scopeKey = scope.kind === 'group' ? `group:${scope.groupId}` : scope.kind === 'hashtag' ? `tag:${scope.tag}` : scope.kind;
  const scopeRef = useRef(scope);
  const readsEveryGroupRef = useRef(readsEveryGroup);
  useEffect(() => {
    scopeRef.current = scope;
    readsEveryGroupRef.current = readsEveryGroup;
  });
  useEffect(
    () =>
      appEvents.subscribe((event) => {
        const action = feedActionFor(scopeRef.current, event, { readsEveryGroup: readsEveryGroupRef.current });
        if (action === null) return;
        // A check still running saw the posts from before this change, and would bring them back.
        checking.current?.abort();
        dispatch(action);
      }),
    [dispatch, scopeKey],
  );

  // Others' changes, as the realtime stream tells them. New posts are looked for only while the feed
  // is on screen: coming back to it checks anyway.
  useLiveSignal((signal) => {
    const step = feedLiveStep(scopeRef.current, signal, { readsEveryGroup: readsEveryGroupRef.current });
    if (step === null) return;
    if (step === 'check') {
      if (focused.current) void check();
      return;
    }
    if (step === 'resync') {
      if (focused.current && Date.now() - lastFetch.current >= RESYNC_FRESH_MS) void check();
      return;
    }
    for (const during of collectors.current) during.push(step);
    dispatch(step);
  });

  // The routing fetches an edited post only when a screen holds it (and, for its "Seen by" faces,
  // when the reader may see who has seen it).
  useEffect(
    () =>
      postHolders.hold((postId) => {
        const { items, pinned, pending } = latest.current;
        const lists = pending === null ? [items, pinned] : [items, pinned, pending.items, pending.pinned ?? []];
        for (const list of lists) {
          const post = list.find((held) => held.id === postId);
          if (post !== undefined) return post;
        }
        return undefined;
      }),
    [],
  );

  // After "N new posts": the first post that wasn't shown before, for screen readers, for a moment
  // (a card that never shows, or goes first, doesn't take focus later).
  const [focusPostId, setFocusPostId] = useState<string | null>(null);
  const focusTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(focusTimer.current), []);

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
      const before = latest.current;
      const shownBefore = new Set([...before.pinned, ...before.items].map((post) => post.id));
      if (!dispatch({ type: 'show-pending', requestId })) return null;
      requestCount.current = requestId;
      // A next page still loading belongs to the old list.
      inFlight.current?.abort();
      const target = firstNewPostId(shownBefore, latest.current);
      setFocusPostId(target);
      clearTimeout(focusTimer.current);
      if (target !== null) focusTimer.current = setTimeout(() => setFocusPostId(null), FOCUS_TARGET_MS);
      return target;
    }, [dispatch]),
    focusPostId,
    tookFocus: useCallback(() => {
      clearTimeout(focusTimer.current);
      setFocusPostId(null);
    }, []),
    claimNoticeAnnouncement: useCallback(() => {
      if (noticeAnnounced.current || latest.current.pending === null) return false;
      noticeAnnounced.current = true;
      return true;
    }, []),
    postsShown,
  };
}
