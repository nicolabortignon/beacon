// The person's notifications against React and the network (notifications.ts): the newest page, pull
// to refresh, the next page at the end, and quiet checks for new ones whenever notifications are
// invalidated (the tab comes into view, the app comes back to the foreground, realtime later) or the
// unread count rises. Marking read shows at once, moves the tab badge at once, and then takes the
// counts the server answers with, unless a newer mark-read (or signing out) has overtaken it.

import type { ListedNotification, UnreadCounts } from '@beacon/core';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ApiClient, ApiError } from './api';
import {
  NO_READ_MARKS,
  countsAfterReadingAll,
  countsAfterReadingOne,
  hasUnread,
  isListLoaded,
  markAllRead,
  markRead,
  notificationListReducer,
  notificationsStore,
  unmarkRead,
  withReadMarks,
  type NotificationListAction,
  type NotificationsStore,
  type ReadMarks,
} from './notifications';
import { listNotifications, markAllNotificationsRead, markNotificationRead } from './notificationsApi';
import { canLoadMoreItems, initialListState, type ListRequest, type ListState } from './pagedList';

export type MarkAllOutcome = { readonly ok: true } | { readonly ok: false; readonly error: ApiError };

export interface NotificationsList {
  readonly state: ListState<ListedNotification>;
  /** As shown: those marked read here show as read. Newest first. */
  readonly items: readonly ListedNotification[];
  readonly counts: UnreadCounts | null;
  /** Whether "Mark all as read" has anything to do. */
  readonly hasUnread: boolean;
  /** Pull to refresh: the newest page again. */
  readonly refresh: () => void;
  readonly loadMore: () => void;
  /** Tries the first page, a refresh or the next page again. */
  readonly retry: () => void;
  /**
   * As it's opened: read here and on the badge at once, then on the server. If that fails it's
   * unread again and everything is checked afresh; it's not worth a message on the screen the reader
   * went to.
   */
  readonly markRead: (notification: ListedNotification) => void;
  /**
   * Everything up to and including the newest sent in the pages shown (even one too malformed to
   * show), so any that arrived since stay unread: at once, then on the server. If that fails they're
   * unread again and the counts are checked afresh. Null when nothing is shown.
   */
  readonly markAllRead: () => Promise<MarkAllOutcome | null>;
  /** While "Mark all as read" waits for the server. */
  readonly markingAll: boolean;
}

/** The newer of two UUIDv7s (the same length in lowercase hex, so they sort in time order as text). */
function newer(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  return b !== null && b > a ? b : a;
}

export function useNotifications(api: ApiClient, store: NotificationsStore = notificationsStore): NotificationsList {
  const [state, setState] = useState<ListState<ListedNotification>>(initialListState);
  const latest = useRef(state);
  // The newest notification the pages shown were sent with, readable or not: what "Mark all" reaches.
  const newestSent = useRef<string | null>(null);
  const requests = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  const checking = useRef<AbortController | null>(null);

  /** Applies an action; false when it changed nothing (a next page while one is loading). */
  const dispatch = useCallback((action: NotificationListAction): boolean => {
    const next = notificationListReducer(latest.current, action);
    if (next === latest.current) return false;
    latest.current = next;
    setState(next);
    return true;
  }, []);

  /** One request at a time: a newer one cancels the older, and the reducer ignores stale answers. */
  const run = useCallback(
    async (request: ListRequest, cursor: string | null) => {
      const requestId = requests.current + 1;
      if (!dispatch({ type: 'start', request, requestId, query: '' })) return;
      requests.current = requestId;
      inFlight.current?.abort();
      // A check still running would answer with the list as it was before this request.
      checking.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      const result = await listNotifications(api, { cursor }, controller.signal);
      if (result.ok) {
        if (dispatch({ type: 'page', requestId, page: result.data })) newestSent.current = newer(newestSent.current, result.data.newestId);
      }
      else if (result.error.kind !== 'aborted') dispatch({ type: 'failed', requestId, error: result.error });
    },
    [api, dispatch],
  );

  useEffect(() => {
    run('search', null);
    return () => {
      inFlight.current?.abort();
      checking.current?.abort();
    };
  }, [run]);

  /** The newest page, fetched quietly and merged in; failures are ignored. A first page that failed is tried again. */
  const check = useCallback(async () => {
    const current = latest.current;
    if (!isListLoaded(current)) {
      if (current.status === 'error') run('search', null);
      return;
    }
    if (current.status === 'loading' && current.request === 'refresh') return;
    checking.current?.abort();
    const controller = new AbortController();
    checking.current = controller;
    const result = await listNotifications(api, {}, controller.signal);
    if (!controller.signal.aborted && result.ok && dispatch({ type: 'checked', page: result.data })) {
      newestSent.current = newer(newestSent.current, result.data.newestId);
    }
  }, [api, dispatch, run]);

  useEffect(() => store.onInvalidate(() => void check()), [store, check]);

  // More have arrived when the count goes up.
  useEffect(() => {
    let previous = store.counts()?.notifications;
    return store.subscribe(() => {
      const next = store.counts()?.notifications;
      if (next !== undefined && previous !== undefined && next > previous) void check();
      previous = next;
    });
  }, [store, check]);

  const counts = useSyncExternalStore(store.subscribe, store.counts, store.counts);

  // Kept in a ref as well, so marking all read can put back exactly what it changed.
  const [marks, setMarks] = useState<ReadMarks>(NO_READ_MARKS);
  const latestMarks = useRef(marks);
  const updateMarks = useCallback((change: (current: ReadMarks) => ReadMarks) => {
    latestMarks.current = change(latestMarks.current);
    setMarks(latestMarks.current);
  }, []);

  const items = useMemo(() => withReadMarks(state.items, marks), [state.items, marks]);
  const shown = useRef(items);
  useEffect(() => {
    shown.current = items;
  });

  const markOneRead = useCallback(
    (notification: ListedNotification) => {
      const current = shown.current.find((item) => item.id === notification.id) ?? notification;
      if (current.readAt !== null) return;
      updateMarks((marked) => markRead(marked, notification.id, new Date().toISOString()));
      const token = store.beginMutation();
      const before = store.counts();
      if (before !== null) store.setCounts(countsAfterReadingOne(before), token);
      // Carries on after the screen has gone (opening a notification leaves it).
      void markNotificationRead(api, notification.id).then((result) => {
        if (result.ok) {
          store.setCounts(result.data, token);
          return;
        }
        updateMarks((marked) => unmarkRead(marked, notification.id));
        store.invalidate();
      });
    },
    [api, store, updateMarks],
  );

  const [markingAll, setMarkingAll] = useState(false);
  const markEverythingRead = useCallback(async (): Promise<MarkAllOutcome | null> => {
    const newestShown = shown.current[0];
    if (newestShown === undefined) return null;
    const upTo = newer(newestShown.id, newestSent.current) ?? newestShown.id;
    const previousUpTo = latestMarks.current.upTo;
    updateMarks((marked) => markAllRead(marked, upTo, new Date().toISOString()));
    const token = store.beginMutation();
    const before = store.counts();
    if (before !== null) store.setCounts(countsAfterReadingAll(before), token);
    setMarkingAll(true);
    const result = await markAllNotificationsRead(api, { upTo });
    setMarkingAll(false);
    if (result.ok) {
      store.setCounts(result.data, token);
      return { ok: true };
    }
    updateMarks((marked) => ({ ...marked, upTo: previousUpTo }));
    // The counts may have moved meanwhile: fetch them rather than put back the old ones.
    store.invalidate();
    return { ok: false, error: result.error };
  }, [api, store, updateMarks]);

  return {
    state,
    items,
    counts,
    hasUnread: hasUnread(items, counts),
    refresh: useCallback(() => {
      run('refresh', null);
    }, [run]),
    loadMore: useCallback(() => {
      if (canLoadMoreItems(latest.current)) run('load-more', latest.current.nextCursor);
    }, [run]),
    retry: useCallback(() => {
      const current = latest.current;
      if (current.request === 'load-more') run('load-more', current.nextCursor);
      else run(current.items.length > 0 ? 'refresh' : 'search', null);
    }, [run]),
    markRead: markOneRead,
    markAllRead: markEverythingRead,
    markingAll,
  };
}
