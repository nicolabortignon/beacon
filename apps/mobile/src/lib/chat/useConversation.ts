// One conversation against React and the network: the conversation and its newest messages, older
// pages as the reader scrolls up, messages as they arrive and as they're edited, deleted or reacted
// to (the realtime routing's chat signals), the reader's own from the outbox, marking read while it's
// on screen, and checks of the newest page when the app comes back from the background, on `resync`,
// and every 15 seconds while the stream isn't live (every five minutes while it is). The reader's own
// actions (Bellatrix): reacting and deleting show at once and go back if the server refuses; editing
// shows once the server has it; replies go through the outbox with the message they answer; a quoted
// message is looked for in older pages.

import { chatExcerpt, type Attachment, type Conversation, type ConversationMessage, type ReactionSummary, type ReactionType } from '@beacon/core';
import type { ChatMessage } from '@beacon/ui-native';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { isProblem, type ApiClient, type ApiError, type ApiResult } from '../api';
import { useLivePollInterval } from '../live/context';
import { deleteUpload } from '../mediaApi';
import type { PhotoSource } from '../media/urls';
import { notificationsStore, type NotificationsStore } from '../notifications';
import { deleteMessage, editMessage, getConversation, listMessages, markConversationRead, removeMessageReaction, setMessageReaction } from './chatApi';
import { conversationsStore, type ConversationsStore } from './conversations';
import {
  appendMessage,
  lastReadAtOpen,
  locallyChanged,
  mergeNewest,
  messagesWithEdit,
  messagesWithHeardEdit,
  messagesWithMessage,
  messagesWithOwnReaction,
  messagesWithReactions,
  messagesWithRemoval,
  prependOlder,
  threadMessages,
  type MessageEdit,
  type MessageRemoval,
  type Reader,
  type ThreadMessages,
} from './model';
import { chatOutbox, pendingIn, type ChatSendFailure, type Outbox, type PendingReply } from './outbox';
import { createReadMarker, type ReadMarker } from './readMarker';
import { chatSignals, openConversations, type ChatSignals, type OpenConversations } from './signals';

/** How often an open conversation checks its newest messages while the stream isn't live. */
export const CONVERSATION_REFRESH_MS = 15_000;

/** The most older pages `findMessage` loads looking for a quoted message: 250 messages, at `FIND_MESSAGE_PAGE_SIZE` a page. */
export const FIND_MESSAGE_PAGES = 5;

/** The messages in each page `findMessage` loads: the most the server gives at a time. */
export const FIND_MESSAGE_PAGE_SIZE = 50;

export interface ConversationDependencies {
  readonly store?: ConversationsStore;
  readonly outbox?: Outbox;
  readonly signals?: ChatSignals;
  readonly open?: OpenConversations;
  readonly counts?: Pick<NotificationsStore, 'beginMutation' | 'setCounts'>;
  /** Loads the authors' photos for the avatars beside their messages (the app's `usePhotoSource`); initials without it. */
  readonly photoSource?: PhotoSource;
  /** The reader's reaction went through, as it finally is (null: none), for screen readers. */
  readonly onReacted?: (reaction: ReactionType | null) => void;
  /** The reader's reaction didn't go through: it's back to the server's. */
  readonly onReactionFailed?: (error: ApiError) => void;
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
  /**
   * The server's messages by id, as the reader sees them (with their own deletions and reactions on
   * their way): what the message actions work on. Messages still in the outbox aren't here.
   */
  readonly messageById: ReadonlyMap<string, ConversationMessage>;
  readonly hasOlder: boolean;
  readonly isLoadingOlder: boolean;
  /** Why the last page of older messages didn't load; null otherwise. Cleared by trying again. */
  readonly olderError: ApiError | null;
  readonly loadOlder: () => void;
  /** The last read message when it first loaded, if anything was unread then (see `lastReadAtOpen`). */
  readonly lastReadMessageId: string | undefined;
  /** The reader left or was removed while it was open. */
  readonly removed: boolean;
  /**
   * Sends a message: its text (`''` with attachments only), its finished uploads in order, and the
   * message it replies to.
   */
  readonly send: (text: string, attachments?: readonly Attachment[], replyTo?: PendingReply | null) => void;
  /**
   * The reader's reaction to a message (null takes it back): shown at once, sent one request at a
   * time with the latest choice, and back to the server's if it fails (`onReactionFailed`).
   */
  readonly react: (messageId: string, reaction: ReactionType | null) => void;
  /** Edits one of the reader's messages: shown once the server has it, which answers with why not otherwise. */
  readonly edit: (messageId: string, body: string) => Promise<ApiResult<ConversationMessage>>;
  /** Deletes one of the reader's messages: a tombstone at once, the message back if the server refuses. */
  readonly remove: (messageId: string) => Promise<ApiResult<void>>;
  /**
   * Whether a message (a reply's quoted message) is loaded, loading up to 5 older pages of 50 (250
   * messages) to find it. Resolves once it's among the messages, or it isn't in those pages.
   */
  readonly findMessage: (messageId: string) => Promise<boolean>;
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
  const loadingOlder = useRef(false);
  const [olderError, setOlderError] = useState<ApiError | null>(null);
  // Messages the reader is deleting, with when they started: tombstones until the server answers.
  const [deleting, setDeleting] = useState<ReadonlyMap<string, string>>(() => new Map());
  // The reader's latest reaction to each message while it differs from the server's, and whether a
  // request for it is on its way; bumping the version shows a change.
  const pendingReactions = useRef(new Map<string, { readonly desired: ReactionType | null; readonly sending: boolean }>());
  const [reactionsVersion, setReactionsVersion] = useState(0);
  // Everyone's counts heard while the reader's own reaction to that message was on its way: taken
  // after its answer, so the reader's reaction isn't counted twice meanwhile.
  const heldCounts = useRef(new Map<string, { readonly counts: ReactionSummary['counts']; readonly total: number }>());
  // The reader's own reaction heard live (it reaches this device too) while their request for that
  // message was on its way: taken after its answer, as counts are, so the count doesn't dip meanwhile.
  const heldOwnReactions = useRef(new Map<string, ReactionType | null>());
  const requests = useRef(new Set<AbortController>());
  const marker = useRef<ReadMarker | null>(null);
  // Messages that arrive while it first loads: the page may have been made before them.
  const arrivedWhileLoading = useRef<ConversationMessage[]>([]);
  // Messages removed since it started loading, by id: a page made before a removal can't bring one back.
  const removals = useRef(new Map<string, MessageRemoval>());
  // The latest edit of each message heard since it started loading (live, or the reader's own): a page
  // made before an edit can't bring the old text back.
  const edits = useRef(new Map<string, MessageEdit>());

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

  /** The reactions to a message now (the server's answer, or everyone's counts heard live). */
  const setReactions = useCallback(
    (messageId: string, counts: ReactionSummary['counts'], total: number, viewerReaction?: ReactionType | null) =>
      withLoaded((loaded) => {
        let messages = messagesWithReactions(loaded.thread.messages, messageId, counts, total);
        if (viewerReaction !== undefined) messages = messagesWithOwnReaction(messages, messageId, viewerReaction);
        return messages === loaded.thread.messages ? loaded : { ...loaded, thread: { ...loaded.thread, messages } };
      }),
    [withLoaded],
  );

  /** The reader's own reaction to a message, set on one of their devices (this one included). */
  const setOwnReaction = useCallback(
    (messageId: string, reaction: ReactionType | null) =>
      withLoaded((loaded) => ({ ...loaded, thread: changed(loaded.thread, (messages) => messagesWithOwnReaction(messages, messageId, reaction)) })),
    [withLoaded],
  );

  /** An edit (live, or the server's answer to the reader's own): shown now, and kept for any page made before it. */
  const applyEdit = useCallback(
    (edit: MessageEdit) => {
      edits.current.set(edit.messageId, edit);
      withLoaded((loaded) => ({ ...loaded, thread: changed(loaded.thread, (messages) => messagesWithEdit(messages, edit)) }));
    },
    [withLoaded],
  );

  /**
   * `thread` with every removal and edit heard so far, in case a page was made before one: a removal
   * is final; an edit holds unless the page has a later one.
   */
  const withHeard = useCallback((thread: ThreadMessages): ThreadMessages => {
    let heard = thread;
    for (const [messageId, removal] of removals.current) heard = removeMessage(heard, messageId, removal);
    for (const edit of edits.current.values()) heard = changed(heard, (messages) => messagesWithHeardEdit(messages, edit));
    return heard;
  }, []);

  const firstLoad = useCallback(async () => {
    update(() => ({ status: 'loading' }));
    arrivedWhileLoading.current = [];
    removals.current = new Map();
    edits.current = new Map();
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
    const thread = withHeard(arrived.reduce(addMessage, { messages: page.data.items, olderCursor: page.data.olderCursor }));
    update(() => ({ status: 'loaded', conversation: conversation.data, thread }));
  }, [api, id, track, update, counts, store, withHeard]);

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
      thread: page.ok ? withHeard(mergeNewest(loaded.thread, page.data)) : loaded.thread,
    }));
  }, [api, id, track, withLoaded, firstLoad, withHeard]);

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
          case 'edit':
            if (signal.conversationId === id) applyEdit(signal.edit);
            break;
          case 'reactions':
            if (signal.conversationId !== id) break;
            if (pendingReactions.current.get(signal.messageId)?.sending === true) heldCounts.current.set(signal.messageId, { counts: signal.counts, total: signal.total });
            else setReactions(signal.messageId, signal.counts, signal.total);
            break;
          case 'ownReaction':
            if (signal.conversationId !== id) break;
            if (pendingReactions.current.get(signal.messageId)?.sending === true) heldOwnReactions.current.set(signal.messageId, signal.reaction);
            else setOwnReaction(signal.messageId, signal.reaction);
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
    [signals, id, withLoaded, check, receive, remove, applyEdit, setReactions, setOwnReaction],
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

  /**
   * Loads the page of older messages (`limit` of them, or the usual page); whether it did (not while
   * one is on its way, nor at the first message).
   */
  const loadOlderPage = useCallback(async (limit?: number): Promise<boolean> => {
    const current = latest.current;
    if (current.status !== 'loaded' || current.thread.olderCursor === null || loadingOlder.current) return false;
    loadingOlder.current = true;
    setLoadingOlder(true);
    setOlderError(null);
    const { signal, done } = track();
    const result = await listMessages(api, id, { before: current.thread.olderCursor, limit }, signal);
    done();
    loadingOlder.current = false;
    if (signal.aborted) return false;
    setLoadingOlder(false);
    if (result.ok) {
      withLoaded((loaded) => ({ ...loaded, thread: withHeard(prependOlder(loaded.thread, result.data)) }));
      return true;
    }
    setOlderError(result.error);
    return false;
  }, [api, id, track, withLoaded, withHeard]);

  const findMessage = useCallback(
    async (messageId: string): Promise<boolean> => {
      for (let pages = 0; ; pages += 1) {
        const current = latest.current;
        if (current.status !== 'loaded') return false;
        if (current.thread.messages.some((message) => message.id === messageId)) return true;
        if (pages >= FIND_MESSAGE_PAGES || !(await loadOlderPage(FIND_MESSAGE_PAGE_SIZE))) return false;
      }
    },
    [loadOlderPage],
  );

  // Reacting: one request at a time per message, always with the reader's latest choice.
  const callbacks = useRef({ onReacted: dependencies.onReacted, onReactionFailed: dependencies.onReactionFailed });
  callbacks.current = { onReacted: dependencies.onReacted, onReactionFailed: dependencies.onReactionFailed };
  const showReactions = useCallback(() => setReactionsVersion((version) => version + 1), []);
  const sendReaction = useCallback(
    async (messageId: string): Promise<void> => {
      const pending = pendingReactions.current.get(messageId);
      if (pending === undefined || pending.sending) return;
      const current = latest.current;
      const confirmed = current.status === 'loaded' ? current.thread.messages.find((message) => message.id === messageId)?.reactions.viewerReaction : undefined;
      if (confirmed === undefined || pending.desired === confirmed) {
        pendingReactions.current.delete(messageId);
        showReactions();
        return;
      }
      const reaction = pending.desired;
      pendingReactions.current.set(messageId, { desired: reaction, sending: true });
      const result = reaction === null ? await removeMessageReaction(api, id, messageId) : await setMessageReaction(api, id, messageId, reaction);
      const held = heldCounts.current.get(messageId);
      heldCounts.current.delete(messageId);
      const heldOwn = heldOwnReactions.current.get(messageId);
      heldOwnReactions.current.delete(messageId);
      const desired = pendingReactions.current.get(messageId)?.desired ?? reaction;
      if (result.ok) setReactions(messageId, result.data.counts, result.data.total, result.data.viewerReaction);
      if (held !== undefined) setReactions(messageId, held.counts, held.total);
      if (heldOwn !== undefined) setOwnReaction(messageId, heldOwn);
      if (!result.ok) {
        pendingReactions.current.delete(messageId);
        showReactions();
        if (result.error.kind !== 'aborted') callbacks.current.onReactionFailed?.(result.error);
        return;
      }
      if (desired !== result.data.viewerReaction) {
        // The reader changed their mind meanwhile: send that, and tell only the final answer.
        pendingReactions.current.set(messageId, { desired, sending: false });
        void sendReaction(messageId);
        return;
      }
      pendingReactions.current.delete(messageId);
      showReactions();
      callbacks.current.onReacted?.(result.data.viewerReaction);
    },
    [api, id, setReactions, setOwnReaction, showReactions],
  );
  const react = useCallback(
    (messageId: string, reaction: ReactionType | null) => {
      const current = pendingReactions.current.get(messageId);
      pendingReactions.current.set(messageId, { desired: reaction, sending: current?.sending ?? false });
      showReactions();
      void sendReaction(messageId);
    },
    [sendReaction, showReactions],
  );

  const edit = useCallback(
    async (messageId: string, body: string): Promise<ApiResult<ConversationMessage>> => {
      const result = await editMessage(api, id, messageId, body);
      if (!result.ok) return result;
      const saved = result.data;
      const excerpt = chatExcerpt(saved.body);
      withLoaded((loaded) => ({ ...loaded, thread: changed(loaded.thread, (messages) => messagesWithMessage(messages, saved)) }));
      if (saved.editedAt !== null) applyEdit({ messageId, body: saved.body, excerpt, editedAt: saved.editedAt });
      store.dispatch({ type: 'edited', conversationId: id, messageId, excerpt });
      return result;
    },
    [api, id, withLoaded, applyEdit, store],
  );

  const removeOwn = useCallback(
    async (messageId: string): Promise<ApiResult<void>> => {
      const deletedAt = new Date().toISOString();
      setDeleting((current) => new Map(current).set(messageId, deletedAt));
      const result = await deleteMessage(api, id, messageId);
      if (result.ok) {
        const removal = { deletedAt, removedByModerator: false };
        remove(messageId, removal);
        store.dispatch({ type: 'removal', conversationId: id, messageId, removal });
      }
      setDeleting((current) => {
        const next = new Map(current);
        next.delete(messageId);
        return next;
      });
      return result;
    },
    [api, id, remove, store],
  );

  const entries = useSyncExternalStore(outbox.subscribe, outbox.snapshot, outbox.snapshot);
  const pending = useMemo(() => pendingIn(entries, id), [entries, id]);
  const photoSource = dependencies.photoSource;
  // The server's messages with the reader's own changes on their way.
  const shown = useMemo(() => {
    const reactions = new Map<string, ReactionType | null>();
    for (const [messageId, entry] of pendingReactions.current) reactions.set(messageId, entry.desired);
    return locallyChanged(thread?.messages ?? [], { deleting, reactions });
    // `reactionsVersion` says when the pending reactions (a ref) changed.
  }, [thread?.messages, deleting, reactionsVersion]);
  const messages = useMemo(() => threadMessages(shown, pending, reader, photoSource), [shown, pending, reader, photoSource]);
  const messageById = useMemo(() => new Map(shown.map((message) => [message.id, message])), [shown]);
  const bodies = useMemo(() => {
    const map = new Map<string, string>();
    for (const message of shown) map.set(message.id, message.body);
    for (const entry of pending) map.set(entry.localId, entry.body);
    return map;
  }, [shown, pending]);
  const attachments = useMemo(() => {
    const map = new Map<string, readonly Attachment[]>();
    // No longer in it: its attachments stop showing (their messages still say what they had).
    if (removed) return map;
    for (const message of shown) {
      if (message.attachments.length > 0 && message.deletedAt === null && !message.removedByModerator) map.set(message.id, message.attachments);
    }
    for (const entry of pending) if (entry.attachments.length > 0) map.set(entry.localId, entry.attachments);
    return map;
  }, [shown, pending, removed]);

  const send = useCallback(
    (text: string, files: readonly Attachment[] = [], replyTo: PendingReply | null = null) => void outbox.send(api, id, text, files, replyTo),
    [outbox, api, id],
  );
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
    messageById,
    hasOlder: thread?.olderCursor != null,
    isLoadingOlder,
    olderError,
    loadOlder: () => void loadOlderPage(),
    lastReadMessageId,
    removed,
    send,
    react,
    edit,
    remove: removeOwn,
    findMessage,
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

/** `thread` with its messages changed by `change`; the same thread when nothing changes. */
function changed(thread: ThreadMessages, change: (messages: readonly ConversationMessage[]) => readonly ConversationMessage[]): ThreadMessages {
  const messages = change(thread.messages);
  return messages === thread.messages ? thread : { ...thread, messages };
}

function removeMessage(thread: ThreadMessages, messageId: string, removal: MessageRemoval): ThreadMessages {
  const messages = messagesWithRemoval(thread.messages, messageId, removal);
  return messages === thread.messages ? thread : { ...thread, messages };
}
