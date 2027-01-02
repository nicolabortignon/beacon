// What each chat event on the realtime stream changes in the app (Avior): the conversations store,
// an open conversation (through chat signals), and the Chat tab's unread count. `message.created`
// carries the whole message, so the thread needs no fetch; the list's row moves to the top and counts
// it as unread when it isn't on screen. `message.deleted` says a message was deleted by its author
// or removed by a moderator: it becomes a tombstone in its place, and stops counting as unread.
// `message.updated` (an edit), `message.reactions.changed` and `message.own_reaction.changed`
// (Bellatrix) go to an open conversation, and an edit to the list's preview, without a fetch.
// `typing.started` and `typing.stopped` (Betelgeuse) go to the typing store, which also lets someone
// go when their message arrives, and forgets everyone whenever the stream drops. Started next to the
// rest of the live routing (../live/routing.ts). Pure apart from the injected client and API, so it
// can be unit-tested in Node.

import { CHAT_LIMITS, type Conversation } from '@beacon/core';
import type { RealtimeClient } from '@beacon/realtime';
import { isProblem, type ApiClient } from '../api';
import { LIVE_REFETCH_SPREAD_MS } from '../live/routing';
import { notificationsStore, type NotificationsStore } from '../notifications';
import { getUnreadCounts } from '../notificationsApi';
import { getConversation, parseConversationMessage } from './chatApi';
import { conversationsStore, isListLoaded, type ConversationsStore } from './conversations';
import { isNewerId, type MessageRemoval } from './model';
import { chatSignals, openConversations, type ChatSignals, type OpenConversations } from './signals';
import { typingStore, type TypingStore } from './typing';

export interface ChatRoutingOptions {
  readonly api: ApiClient;
  /** The signed-in person: their own messages mark a conversation read rather than unread. */
  readonly readerId: string;
  readonly store?: ConversationsStore;
  /** The unread counts the tab badges show. */
  readonly counts?: Pick<NotificationsStore, 'counts' | 'setCounts' | 'beginFetch' | 'fetched'>;
  readonly signals?: ChatSignals;
  readonly open?: OpenConversations;
  /** Who is typing where (Betelgeuse). */
  readonly typing?: TypingStore;
  /** Random numbers in [0, 1), for spreading fetches. `Math.random` by default. */
  readonly random?: () => number;
}

/**
 * Keeps chat in step with the realtime stream. Returns a function that stops routing.
 *
 * The badge's chat count (conversations with unread messages) is kept without a request when the
 * store knows the conversation: someone else's message in one with nothing unread adds one, in one
 * with unread messages already, nothing. Otherwise the counts are fetched again, gathered over a
 * spread wait. A conversation on screen isn't counted: its screen marks it read, and that answer
 * carries the counts.
 */
export function routeChatEvents(client: RealtimeClient, options: ChatRoutingOptions): () => void {
  const { api, readerId } = options;
  const store = options.store ?? conversationsStore;
  const counts = options.counts ?? notificationsStore;
  const signals = options.signals ?? chatSignals;
  const open = options.open ?? openConversations;
  const typing = options.typing ?? typingStore;
  const random = options.random ?? Math.random;

  let isStopped = false;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const requests = new Set<AbortController>();

  /** Runs `task` once after a random wait up to `spreadMs`, however often it's asked meanwhile. */
  function soon(key: string, spreadMs: number, task: () => void) {
    if (timers.has(key)) return;
    timers.set(
      key,
      setTimeout(
        () => {
          timers.delete(key);
          if (!isStopped) task();
        },
        Math.floor(random() * spreadMs),
      ),
    );
  }

  async function request<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
    const controller = new AbortController();
    requests.add(controller);
    try {
      const result = await run(controller.signal);
      return isStopped ? null : result;
    } finally {
      requests.delete(controller);
    }
  }

  function refreshCounts(spreadMs: number) {
    soon('chat-counts', spreadMs, () => {
      const token = counts.beginFetch();
      void request((signal) => getUnreadCounts(api, signal)).then((result) => {
        if (result?.ok === true) counts.fetched(token, result.data);
      });
    });
  }

  /** One more conversation with unread messages, without asking (at most 100, which stands for "99+"). */
  function countOneMoreUnread() {
    const current = counts.counts();
    if (current === null) refreshCounts(LIVE_REFETCH_SPREAD_MS.content);
    else if (current.chat < CHAT_LIMITS.maxUnreadCount) counts.setCounts({ ...current, chat: current.chat + 1 });
  }

  /** Fetches the conversation after a spread wait, for the list and an open screen; gone, it's removed. */
  function refetch(conversationId: string, spreadMs: number) {
    soon(`conversation:${conversationId}`, spreadMs, () => {
      void request((signal) => getConversation(api, conversationId, signal)).then((result) => {
        if (result === null) return;
        if (result.ok) {
          store.dispatch({ type: 'fetched', conversation: result.data });
          signals.emit({ type: 'conversation', conversation: result.data });
        } else if (isProblem(result.error, 'not_found')) {
          store.dispatch({ type: 'removed', conversationId });
          signals.emit({ type: 'removed', conversationId });
        }
      });
    });
  }

  /**
   * A message was deleted (`message.deleted`: by its author, or a moderator removed it): an open
   * conversation shows a tombstone in its place, and where it's the last message, the list's preview
   * says it was removed. Nothing moves. The server no longer counts it as unread, so when the reader
   * may not have read it, the conversation and the badge's counts are fetched again rather than
   * guessed at (a replayed event, a count that stopped at "99+"). Every way a deletion arrives comes
   * through here.
   */
  function applyRemoval(conversationId: string, messageId: string, removal: MessageRemoval) {
    const before = store.find(conversationId);
    store.dispatch({ type: 'removal', conversationId, messageId, removal });
    signals.emit({ type: 'removal', conversationId, messageId, removal });
    // It reaches every member: their devices spread the fetches.
    if (before === undefined) refreshCounts(LIVE_REFETCH_SPREAD_MS.content);
    else if (mayBeUnread(before, messageId)) {
      refetch(conversationId, LIVE_REFETCH_SPREAD_MS.content);
      refreshCounts(LIVE_REFETCH_SPREAD_MS.content);
    }
  }

  /**
   * Whether `messageId` may be one the reader hadn't read in `conversation`: after their last read
   * message, while it has unread messages, and not known to be their own.
   */
  function mayBeUnread(conversation: Conversation, messageId: string): boolean {
    if (conversation.unreadCount === 0 || !isNewerId(messageId, conversation.lastReadMessageId)) return false;
    const last = conversation.lastMessage;
    return last?.id !== messageId || last.author.id !== readerId;
  }

  const stops = [
    client.on('message.created', ({ conversationId, message: data }) => {
      // The stream checks only the envelope: the message is read as a page's are, so a malformed
      // attachment is dropped (the message kept) and a message that can't be read is ignored.
      const message = parseConversationMessage(data);
      if (message === undefined) return;
      // Their message is what they were typing.
      typing.stopped(conversationId, message.author.id);
      signals.emit({ type: 'message', message });
      const own = message.author.id === readerId;
      // Replayed after it was deleted, it comes as its tombstone: nothing to read, and the server
      // doesn't count it.
      const unread = !own && message.deletedAt === null;
      const onScreen = open.isOpen(conversationId);
      const before = store.find(conversationId);
      store.dispatch({ type: 'message', message, own, counts: unread && !onScreen });
      if (before === undefined && isListLoaded(store.snapshot())) refetch(conversationId, LIVE_REFETCH_SPREAD_MS.personal);
      if (onScreen) return;
      if (unread) {
        if (before === undefined) refreshCounts(LIVE_REFETCH_SPREAD_MS.content);
        else if (before.unreadCount === 0) countOneMoreUnread();
      } else if (own && (before === undefined || before.unreadCount > 0)) {
        // Replying on another device read it there.
        refreshCounts(LIVE_REFETCH_SPREAD_MS.personal);
      }
    }),

    client.on('message.deleted', ({ conversationId, messageId, deletedAt, removedByModerator }) => {
      applyRemoval(conversationId, messageId, { deletedAt, removedByModerator });
    }),

    client.on('message.updated', ({ conversationId, messageId, body, excerpt, editedAt }) => {
      // Only its text changed: nothing moves, nothing is unread, nothing to ask.
      store.dispatch({ type: 'edited', conversationId, messageId, excerpt });
      signals.emit({ type: 'edit', conversationId, edit: { messageId, body, excerpt, editedAt } });
    }),

    client.on('message.reactions.changed', ({ conversationId, messageId, counts, total }) => {
      signals.emit({ type: 'reactions', conversationId, messageId, counts, total });
    }),

    client.on('message.own_reaction.changed', ({ conversationId, messageId, reaction }) => {
      signals.emit({ type: 'ownReaction', conversationId, messageId, reaction });
    }),

    client.on('conversation.updated', ({ conversationId }) => {
      // A People screen open on it fetches its people again (only the few showing it do).
      signals.emit({ type: 'updated', conversationId });
      // It reaches every member: their devices spread the fetch.
      if (store.find(conversationId) !== undefined || open.isOpen(conversationId)) refetch(conversationId, LIVE_REFETCH_SPREAD_MS.content);
    }),

    client.on('conversation.membership.changed', ({ conversationId, role }) => {
      if (role !== null) {
        refetch(conversationId, LIVE_REFETCH_SPREAD_MS.personal);
        return;
      }
      const had = store.find(conversationId);
      store.dispatch({ type: 'removed', conversationId });
      signals.emit({ type: 'removed', conversationId });
      if (had === undefined || had.unreadCount > 0) refreshCounts(LIVE_REFETCH_SPREAD_MS.personal);
    }),

    client.onResync(() => {
      store.invalidate();
      signals.emit({ type: 'resync' });
    }),

    client.on('typing.started', ({ conversationId, userId }) => {
      // The server never says it of the reader; a client never shows it either.
      if (userId !== readerId) typing.started(conversationId, userId);
    }),

    client.on('typing.stopped', ({ conversationId, userId }) => {
      typing.stopped(conversationId, userId);
    }),

    client.onStatus((status) => {
      // A `typing.stopped` sent while the stream was down is never replayed: start again from nobody.
      if (status !== 'open') typing.clear();
    }),
  ];

  return () => {
    isStopped = true;
    for (const stop of stops) stop();
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    for (const controller of requests) controller.abort();
    requests.clear();
  };
}
