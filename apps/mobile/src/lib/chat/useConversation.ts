// One conversation against React and the network: the conversation and its newest messages, older
// pages as the reader scrolls up, messages as they arrive and as moderators remove them (the realtime
// routing's chat signals), the reader's own from the outbox, marking read while it's on screen, and
// checks of the newest page when the app comes back from the background, on `resync`, and every 15
// seconds while the stream isn't live (every five minutes while it is).

import type { Attachment, Conversation, ConversationMessage } from '@beacon/core';
import type { ChatMessage } from '@beacon/ui-native';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { isProblem, type ApiClient, type ApiError } from '../api';
import { useLivePollInterval } from '../live/context';
import { deleteUpload } from '../mediaApi';
import type { PhotoSource } from '../media/urls';
import { notificationsStore, type NotificationsStore } from '../notifications';
import { getConversation, listMessages, markConversationRead } from './chatApi';
import { conversationsStore, type ConversationsStore } from './conversations';
import {
  appendMessage,
  lastReadAtOpen,
  mergeNewest,
  messagesWithRemoval,
  prependOlder,
  threadMessages,
  type MessageRemoval,
  type Reader,
  type ThreadMessages,
} from './model';
import { chatOutbox, pendingIn, type ChatSendFailure, type Outbox } from './outbox';
import { createReadMarker, type ReadMarker } from './readMarker';
import { chatSignals, openConversations, type ChatSignals, type OpenConversations } from './signals';

/** How often an open conversation checks its newest messages while the stream isn't live. */
export const CONVERSATION_REFRESH_MS = 15_000;

export interface ConversationDependencies {
  readonly store?: ConversationsStore;
  readonly outbox?: Outbox;
  readonly signals?: ChatSignals;
  readonly open?: OpenConversations;
  readonly counts?: Pick<NotificationsStore, 'beginMutation' | 'setCounts'>;
  /** Loads the authors' photos for the avatars beside their messages (the app's `usePhotoSource`); initials without it. */
  readonly photoSource?: PhotoSource;
}

type Loaded = { readonly conversation: Conversation; readonly thread: ThreadMessages };

type LoadState =
  | { readonly status: 'loading' }
  | ({ readonly status: 'loaded' } & Loaded)
  | { readonly status: 'error'; readonly error: ApiError };

export interface ConversationThread {
  /** Null until it has loaded. */
  readonly conversation: Conversation | null;
  /** Why it couldn't be loaded (`not_found`: the reader isn't in it); null otherwise. */
  readonly error: ApiError | null;
  readonly isLoading: boolean;
  /** For the thread: the server's messages, then the outbox's. */
  readonly messages: readonly ChatMessage[];
  /** Each message's Beacon Markdown by its id in the thread, for drawing its body. */
  readonly bodies: ReadonlyMap<string, string>;
  /**
   * The attachments of each message that has some, by its id in the thread: none once it's deleted,
   * and none at all once the reader is `removed`.
   */
  readonly attachments: ReadonlyMap<string, readonly Attachment[]>;
  readonly hasOlder: boolean;
  readonly isLoadingOlder: boolean;
  /** Why the last page of older messages didn't load; null otherwise. Cleared by trying again. */
  readonly olderError: ApiError | null;
  readonly loadOlder: () => void;
  /** The last read message when it first loaded, if anything was unread then (see `lastReadAtOpen`). */
  readonly lastReadMessageId: string | undefined;
  /** The reader left or was removed while it was open. */
  readonly removed: boolean;
  /** Sends a message: its text (`''` with attachments only) and its finished uploads, in order. */
  readonly send: (text: string, attachments?: readonly Attachment[]) => void;
  /** A failed message's failure, by its id in the thread. */
  readonly failureOf: (localId: string) => ChatSendFailure | null;
  readonly retry: (localId: string) => void;
  /** Deletes a failed message, and its uploads with it. */
  readonly discard: (localId: string) => void;
  /** Loads it again after it failed to load. */
  readonly reload: () => void;
}

export function useConversation(api: ApiClient, id: string, reader: Reader | null, dependencies: ConversationDependencies = {}): ConversationThread {
  const store = dependencies.store ?? conversationsStore;
  const outbox = dependencies.outbox ?? chatOutbox;
  const signals = dependencies.signals ?? chatSignals;
  const open = dependencies.open ?? openConversations;
  const counts = dependencies.counts ?? notificationsStore;

  const [load, setLoad] = useState<LoadState>({ status: 'loading' });
  const latest = useRef(load);
  const update = useCallback((change: (current: LoadState) => LoadState) => {
    latest.current = change(latest.current);
    setLoad(latest.current);
  }, []);
  const [removed, setRemoved] = useState(false);
  const [lastReadMessageId, setLastReadMessageId] = useState<string | undefined>(undefined);
  const [isLoadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState<ApiError | null>(null);
  const requests = useRef(new Set<AbortController>());
  const marker = useRef<ReadMarker | null>(null);
  // Messages that arrive while it first loads: the page may have been made before them.
  const arrivedWhileLoading = useRef<ConversationMessage[]>([]);
  // Messages removed since it started loading, by id: a page made before a removal can't bring one back.
  const removals = useRef(new Map<string, MessageRemoval>());

  const track = useCallback(() => {
    const controller = new AbortController();
    requests.current.add(controller);
    return { signal: controller.signal, done: () => requests.current.delete(controller) };
  }, []);

  const withLoaded = useCallback(
    (change: (loaded: Loaded) => Loaded) => update((current) => (current.status === 'loaded' ? { status: 'loaded', ...change(current) } : current)),
    [update],
  );

  /** A message sent in it (live, or the reader's own): added at the end, or kept until it has loaded. */
  const receive = useCallback(
    (message: ConversationMessage) => {
      if (latest.current.status === 'loaded') withLoaded((loaded) => ({ ...loaded, thread: addMessage(loaded.thread, message) }));
      else arrivedWhileLoading.current.push(message);
    },
    [withLoaded],
  );

  /** A message removed (by a moderator): a tombstone in its place, now and in any page that comes later. */
  const remove = useCallback(
    (messageId: string, removal: MessageRemoval) => {
      removals.current.set(messageId, removal);
      withLoaded((loaded) => ({ ...loaded, thread: removeMessage(loaded.thread, messageId, removal) }));
    },
    [withLoaded],
  );

  /** `thread` with every removal heard so far, in case a page was made before one. */
  const withRemovals = useCallback((thread: ThreadMessages): ThreadMessages => {
    let removed = thread;
    for (const [messageId, removal] of removals.current) removed = removeMessage(removed, messageId, removal);
    return removed;
  }, []);

  const firstLoad = useCallback(async () => {
    update(() => ({ status: 'loading' }));
    arrivedWhileLoading.current = [];
    removals.current = new Map();
    const { signal, done } = track();
    const [conversation, page] = await Promise.all([getConversation(api, id, signal), listMessages(api, id, {}, signal)]);
    done();
    if (signal.aborted) return;
    if (!conversation.ok) {
      update(() => ({ status: 'error', error: conversation.error }));
      return;
    }
    if (!page.ok) {
      update(() => ({ status: 'error', error: page.error }));
      return;
    }
    // Captured once: the unread line stays where it was while the reader marks messages read.
    if (marker.current === null) {
      setLastReadMessageId(lastReadAtOpen(conversation.data));
      marker.current = createReadMarker({
        lastRead: conversation.data.lastReadMessageId,
        send: async (upTo) => {
          const token = counts.beginMutation();
          const result = await markConversationRead(api, id, upTo);
          if (!result.ok) return false;
          counts.setCounts(result.data, token);
          store.dispatch({ type: 'read', conversationId: id, upTo });
          return true;
        },
      });
    }
    const arrived = arrivedWhileLoading.current;
    arrivedWhileLoading.current = [];
    const thread = withRemovals(arrived.reduce(addMessage, { messages: page.data.items, olderCursor: page.data.olderCursor }));
    update(() => ({ status: 'loaded', conversation: conversation.data, thread }));
  }, [api, id, track, update, counts, store, withRemovals]);

  /** The conversation and its newest page, fetched quietly and merged in; failures are ignored. */
  const check = useCallback(async () => {
    if (latest.current.status !== 'loaded') {
      if (latest.current.status === 'error') void firstLoad();
      return;
    }
    const { signal, done } = track();
    const [conversation, page] = await Promise.all([getConversation(api, id, signal), listMessages(api, id, {}, signal)]);
    done();
    if (signal.aborted) return;
    if (!conversation.ok && isProblem(conversation.error, 'not_found')) {
      setRemoved(true);
      return;
    }
    withLoaded((loaded) => ({
      conversation: conversation.ok ? conversation.data : loaded.conversation,
      thread: page.ok ? withRemovals(mergeNewest(loaded.thread, page.data)) : loaded.thread,
    }));
  }, [api, id, track, withLoaded, firstLoad, withRemovals]);

  useEffect(() => {
    void firstLoad();
    const inFlight = requests.current;
    return () => {
      for (const controller of inFlight) controller.abort();
      inFlight.clear();
      marker.current?.stop();
      // Mounted again (as React's strict mode does), it loads afresh and makes a new one.
      marker.current = null;
    };
  }, [firstLoad]);

  // Live: messages, the conversation as it is now, removal, resync.
  useEffect(
    () =>
      signals.subscribe((signal) => {
        switch (signal.type) {
          case 'message':
            if (signal.message.conversationId === id) receive(signal.message);
            break;
          case 'removal':
            if (signal.conversationId === id) remove(signal.messageId, signal.removal);
            break;
          case 'conversation':
            if (signal.conversation.id === id) withLoaded((loaded) => ({ ...loaded, conversation: signal.conversation }));
            break;
          case 'removed':
            if (signal.conversationId === id) setRemoved(true);
            break;
          case 'resync':
            void check();
            break;
        }
      }),
    [signals, id, withLoaded, check, receive, remove],
  );

  // The reader's own messages: the server's takes the pending one's place, even without the stream.
  // One the reader may no longer send (`403`): the conversation is fetched again, so the composer says why.
  useEffect(() => {
    const stopSent = outbox.onSent((sent) => {
      if (sent.conversationId === id) receive(sent.message);
    });
    const stopFailed = outbox.onFailed(({ entry, failure }) => {
      if (entry.conversationId === id && failure.forbidden) void check();
    });
    return () => {
      stopSent();
      stopFailed();
    };
  }, [outbox, id, check, receive]);

  // On screen: held open, so its messages aren't counted as unread, and marked read as they show.
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(AppState.currentState === 'active');
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      const release = open.hold(id);
      return () => {
        release();
        setFocused(false);
      };
    }, [open, id]),
  );
  useEffect(() => {
    let wasInBackground = AppState.currentState === 'background';
    const subscription = AppState.addEventListener('change', (next) => {
      setActive(next === 'active');
      if (next === 'background') wasInBackground = true;
      else if (next === 'active' && wasInBackground) {
        wasInBackground = false;
        void check();
      }
    });
    return () => subscription.remove();
  }, [check]);

  const thread = load.status === 'loaded' ? load.thread : null;
  const newest = thread?.messages[thread.messages.length - 1];
  useEffect(() => {
    if (newest === undefined || !focused || !active || removed || newest.author.id === reader?.id) return;
    marker.current?.mark(newest.id);
  }, [newest, focused, active, removed, reader?.id]);

  // The fallback check, while it's on screen.
  const pollMs = useLivePollInterval(CONVERSATION_REFRESH_MS);
  useEffect(() => {
    if (!focused) return;
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void check();
    }, pollMs);
    return () => clearInterval(timer);
  }, [focused, check, pollMs]);

  const loadOlder = useCallback(async () => {
    const current = latest.current;
    if (current.status !== 'loaded' || current.thread.olderCursor === null || isLoadingOlder) return;
    setLoadingOlder(true);
    setOlderError(null);
    const { signal, done } = track();
    const result = await listMessages(api, id, { before: current.thread.olderCursor }, signal);
    done();
    if (signal.aborted) return;
    setLoadingOlder(false);
    if (result.ok) withLoaded((loaded) => ({ ...loaded, thread: withRemovals(prependOlder(loaded.thread, result.data)) }));
    else setOlderError(result.error);
  }, [api, id, isLoadingOlder, track, withLoaded, withRemovals]);

  const entries = useSyncExternalStore(outbox.subscribe, outbox.snapshot, outbox.snapshot);
  const pending = useMemo(() => pendingIn(entries, id), [entries, id]);
  const photoSource = dependencies.photoSource;
  const messages = useMemo(() => threadMessages(thread?.messages ?? [], pending, reader, photoSource), [thread?.messages, pending, reader, photoSource]);
  const bodies = useMemo(() => {
    const map = new Map<string, string>();
    for (const message of thread?.messages ?? []) map.set(message.id, message.body);
    for (const entry of pending) map.set(entry.localId, entry.body);
    return map;
  }, [thread?.messages, pending]);
  const attachments = useMemo(() => {
    const map = new Map<string, readonly Attachment[]>();
    // No longer in it: its attachments stop showing (their messages still say what they had).
    if (removed) return map;
    for (const message of thread?.messages ?? []) {
      if (message.attachments.length > 0 && message.deletedAt === null && !message.removedByModerator) map.set(message.id, message.attachments);
    }
    for (const entry of pending) if (entry.attachments.length > 0) map.set(entry.localId, entry.attachments);
    return map;
  }, [thread?.messages, pending, removed]);

  const send = useCallback((text: string, files: readonly Attachment[] = []) => void outbox.send(api, id, text, files), [outbox, api, id]);
  const retry = useCallback((localId: string) => outbox.retry(api, localId), [outbox, api]);
  const discard = useCallback(
    (localId: string) => {
      // A message that wasn't sent: its uploads will never be attached, so they go now rather than in 24 hours.
      const discarded = outbox.discard(localId);
      for (const attachment of discarded?.attachments ?? []) void deleteUpload(api, attachment.id).catch(() => undefined);
    },
    [outbox, api],
  );
  const failureOf = useCallback((localId: string) => pending.find((entry) => entry.localId === localId)?.failure ?? null, [pending]);

  return {
    conversation: load.status === 'loaded' ? load.conversation : null,
    error: load.status === 'error' ? load.error : null,
    isLoading: load.status === 'loading',
    messages,
    bodies,
    attachments,
    hasOlder: thread?.olderCursor != null,
    isLoadingOlder,
    olderError,
    loadOlder: () => void loadOlder(),
    lastReadMessageId,
    removed,
    send,
    failureOf,
    retry,
    discard,
    reload: () => void firstLoad(),
  };
}

function addMessage(thread: ThreadMessages, message: ConversationMessage): ThreadMessages {
  const messages = appendMessage(thread.messages, message);
  return messages === thread.messages ? thread : { ...thread, messages };
}

function removeMessage(thread: ThreadMessages, messageId: string, removal: MessageRemoval): ThreadMessages {
  const messages = messagesWithRemoval(thread.messages, messageId, removal);
  return messages === thread.messages ? thread : { ...thread, messages };
}
