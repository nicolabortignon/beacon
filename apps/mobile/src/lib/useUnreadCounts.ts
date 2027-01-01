// The unread counts for the tab badge, against React and the network. They're fetched when the tabs
// open, when it comes back from the background, whenever notifications are invalidated (the realtime
// stream's `notification.created`, the Notifications tab coming into view), and every minute while the
// app is in the foreground (every five while the stream is live). Marking read sets them from the
// server's answer (see useNotifications), so the badge moves without another request.

import type { UnreadCounts } from '@beacon/core';
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import type { ApiClient } from './api';
import { useLivePollInterval } from './live/context';
import { UNREAD_COUNTS_REFRESH_MS, notificationsStore, type NotificationsStore } from './notifications';
import { getUnreadCounts } from './notificationsApi';

/** The unread counts, or null before the first answer. */
export function useUnreadCounts(store: NotificationsStore = notificationsStore): UnreadCounts | null {
  return useSyncExternalStore(store.subscribe, store.counts, store.counts);
}

/**
 * Keeps the unread counts up to date while signed in. Mount it once, in the tabs' layout: signing out
 * removes the tabs, and the counts go with them.
 */
export function useUnreadCountsUpdates(api: ApiClient, store: NotificationsStore = notificationsStore): void {
  const inFlight = useRef<AbortController | null>(null);

  /** One check at a time: a newer one cancels the older. Failures are quiet; the badge keeps what it had. */
  const fetchCounts = useCallback(async () => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const token = store.beginFetch();
    const result = await getUnreadCounts(api, controller.signal);
    if (inFlight.current === controller) inFlight.current = null;
    if (result.ok) store.fetched(token, result.data);
  }, [api, store]);

  useEffect(() => {
    fetchCounts();
    const stopListening = store.onInvalidate(() => void fetchCounts());
    // Back from the background (even by way of inactive): the list may have news too. Not after only
    // being inactive, behind the app switcher or a system alert, which is too brief to matter.
    let wasInBackground = AppState.currentState === 'background';
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'background') wasInBackground = true;
      else if (next === 'active' && wasInBackground) {
        wasInBackground = false;
        store.invalidate();
      }
    });
    return () => {
      stopListening();
      subscription.remove();
      inFlight.current?.abort();
    };
  }, [fetchCounts, store]);

  // Every minute in the foreground, or every five while the realtime stream is live.
  const pollMs = useLivePollInterval(UNREAD_COUNTS_REFRESH_MS);
  useEffect(() => {
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') fetchCounts();
    }, pollMs);
    return () => clearInterval(timer);
  }, [fetchCounts, pollMs]);

  // The counts were this person's.
  useEffect(() => () => store.clear(), [store]);
}
