// The reader's conversations against React and the network (conversations.ts): the first page when
// the Chat tab first opens, pull to refresh, the next page at the end, and quiet checks of the first
// page when the tab comes back into view, when the app comes back from the background, on `resync`
// (the store is invalidated), and every minute while the tab is in view (every five while the stream
// is live). The realtime routing changes the store in between.

import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import type { ApiClient } from '../api';
import { useLivePollInterval } from '../live/context';
import { canLoadMoreItems, type ListRequest } from '../pagedList';
import { getConversation, listConversations } from './chatApi';
import { CONVERSATIONS_REFRESH_MS, conversationsStore, isListLoaded, type ConversationsState, type ConversationsStore } from './conversations';
import { chatOutbox, type Outbox } from './outbox';

export interface ConversationsList {
  readonly state: ConversationsState;
  /** Pull to refresh: the first page again. */
  readonly refresh: () => void;
  readonly loadMore: () => void;
  /** Tries the first page, a refresh or the next page again. */
  readonly retry: () => void;
}

export function useConversations(api: ApiClient, store: ConversationsStore = conversationsStore): ConversationsList {
  const state = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const inFlight = useRef<AbortController | null>(null);
  const checking = useRef<AbortController | null>(null);

  /** One request at a time: a newer one cancels the older, and the reducer ignores stale answers. */
  const run = useCallback(
    async (request: ListRequest, cursor: string | null) => {
      // Numbered after the store's own, which signing out moves on, so no answer from before lands.
      const requestId = store.snapshot().requestId + 1;
      if (!store.dispatch({ type: 'start', request, requestId })) return;
      inFlight.current?.abort();
      checking.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      const result = await listConversations(api, { cursor }, controller.signal);
      if (inFlight.current === controller) inFlight.current = null;
      if (result.ok) store.dispatch({ type: 'page', requestId, page: result.data });
      else if (result.error.kind !== 'aborted') store.dispatch({ type: 'failed', requestId, error: result.error });
    },
    [api, store],
  );

  /** The first page, fetched quietly and merged in; failures are ignored. A first page that failed is tried again. */
  const check = useCallback(async () => {
    const current = store.snapshot();
    if (!isListLoaded(current)) {
      if (current.status === 'error') void run('search', null);
      return;
    }
    if (current.status === 'loading' && current.request === 'refresh') return;
    checking.current?.abort();
    const controller = new AbortController();
    checking.current = controller;
    const result = await listConversations(api, {}, controller.signal);
    if (checking.current === controller) checking.current = null;
    if (!controller.signal.aborted && result.ok) store.dispatch({ type: 'checked', page: result.data });
  }, [api, store, run]);

  useEffect(() => {
    // The routing may have kept the store up to date since it was loaded; only a list never loaded starts afresh.
    if (isListLoaded(store.snapshot())) void check();
    else void run('search', null);
    const stopListening = store.onInvalidate(() => void check());
    return () => {
      stopListening();
      inFlight.current?.abort();
      checking.current?.abort();
    };
  }, [store, run, check]);

  // While the tab is in view: coming back to it (not its first focus, which just loaded), back from
  // the background (not after only being inactive), and every minute, or five while live.
  const focusedBefore = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (focusedBefore.current) void check();
      focusedBefore.current = true;
      let wasInBackground = AppState.currentState === 'background';
      const subscription = AppState.addEventListener('change', (next) => {
        if (next === 'background') wasInBackground = true;
        else if (next === 'active' && wasInBackground) {
          wasInBackground = false;
          void check();
        }
      });
      return () => subscription.remove();
    }, [check]),
  );
  const pollMs = useLivePollInterval(CONVERSATIONS_REFRESH_MS);
  useFocusEffect(
    useCallback(() => {
      const timer = setInterval(() => {
        if (AppState.currentState === 'active') void check();
      }, pollMs);
      return () => clearInterval(timer);
    }, [check, pollMs]),
  );

  const refresh = useCallback(() => void run('refresh', null), [run]);
  const loadMore = useCallback(() => {
    const current = store.snapshot();
    if (canLoadMoreItems(current)) void run('load-more', current.nextCursor);
  }, [run, store]);
  const retry = useCallback(() => {
    const current = store.snapshot();
    if (current.status !== 'error') return;
    if (current.request === 'load-more') void run('load-more', current.nextCursor);
    else void run(isListLoaded(current) ? 'refresh' : 'search', null);
  }, [run, store]);

  return { state, refresh, loadMore, retry };
}

/**
 * Chat while signed in, whether the Chat tab has been opened or not. Mount it once, in the tabs'
 * layout, which signing out removes. The reader's own messages, once sent, move their conversation to
 * the top of the list even while the stream is down (a new one-to-one's first message is fetched, as
 * the list doesn't have it yet). Signing out forgets the conversations and unsent messages.
 */
export function useChatSession(api: ApiClient, store: ConversationsStore = conversationsStore, outbox: Outbox = chatOutbox): void {
  useEffect(() => {
    const requests = new Set<AbortController>();
    const stopSent = outbox.onSent(({ conversationId, message }) => {
      store.dispatch({ type: 'message', message, own: true, counts: false });
      if (store.find(conversationId) !== undefined || !isListLoaded(store.snapshot())) return;
      const controller = new AbortController();
      requests.add(controller);
      void getConversation(api, conversationId, controller.signal).then((result) => {
        requests.delete(controller);
        if (result.ok) store.dispatch({ type: 'fetched', conversation: result.data });
      });
    });
    return () => {
      stopSent();
      for (const controller of requests) controller.abort();
    };
  }, [api, store, outbox]);

  useEffect(
    () => () => {
      store.clear();
      outbox.clear();
    },
    [store, outbox],
  );
}
