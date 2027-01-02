// What each chat event on the realtime stream changes in the app (Avior): the conversations store,
// an open conversation (through chat signals), and the Chat tab's unread count. `message.created`
// carries the whole message, so the thread needs no fetch; the list's row moves to the top and counts
// it as unread when it isn't on screen. `message.updated` carries a message a moderator removed
// (Eltanin), which becomes a tombstone in its place. Started next to the rest of the live routing
// (../live/routing.ts). Pure apart from the injected client and API, so it can be unit-tested in Node.

import { CHAT_LIMITS } from '@beacon/core';
import type { RealtimeClient } from '@beacon/realtime';
import { isProblem, type ApiClient } from '../api';
import { LIVE_REFETCH_SPREAD_MS } from '../live/routing';
import { notificationsStore, type NotificationsStore } from '../notifications';
import { getUnreadCounts } from '../notificationsApi';
import { getConversation } from './chatApi';
import { conversationsStore, isListLoaded, type ConversationsStore } from './conversations';
import type { MessageRemoval } from './model';
import { chatSignals, openConversations, type ChatSignals, type OpenConversations } from './signals';

export interface ChatRoutingOptions {
  readonly api: ApiClient;
  /** The signed-in person: their own messages mark a conversation read rather than unread. */
  readonly readerId: string;
  readonly store?: ConversationsStore;
  /** The unread counts the tab badges show. */
  readonly counts?: Pick<NotificationsStore, 'counts' | 'setCounts' | 'beginFetch' | 'fetched'>;
  readonly signals?: ChatSignals;
  readonly open?: OpenConversations;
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
   * A message was deleted (so far only by a moderator, Eltanin's `message.updated`): an open
   * conversation shows a tombstone in its place, and where it's the last message, the list's preview
   * goes blank. Nothing moves, and unread counts stay (the server still counts it). Every way a
   * deletion arrives comes through here.
   */
  function applyRemoval(conversationId: string, messageId: string, removal: MessageRemoval) {
    store.dispatch({ type: 'removal', conversationId, messageId });
    signals.emit({ type: 'removal', conversationId, messageId, removal });
  }

  const stops = [
    client.on('message.created', ({ conversationId, message }) => {
      signals.emit({ type: 'message', message });
      const own = message.author.id === readerId;
      const onScreen = open.isOpen(conversationId);
      const before = store.find(conversationId);
      store.dispatch({ type: 'message', message, own, counts: !own && !onScreen });
      if (before === undefined && isListLoaded(store.snapshot())) refetch(conversationId, LIVE_REFETCH_SPREAD_MS.personal);
      if (onScreen) return;
      if (!own) {
        if (before === undefined) refreshCounts(LIVE_REFETCH_SPREAD_MS.content);
        else if (before.unreadCount === 0) countOneMoreUnread();
      } else if (before === undefined || before.unreadCount > 0) {
        // Replying on another device read it there.
        refreshCounts(LIVE_REFETCH_SPREAD_MS.personal);
      }
    }),

    client.on('message.updated', ({ conversationId, message }) => {
      // A message changes only when a moderator removes it (Eltanin): it comes as its tombstone.
      const { id, deletedAt, removedByModerator } = message;
      if (deletedAt !== null) applyRemoval(conversationId, id, { deletedAt, removedByModerator });
    }),

    client.on('conversation.updated', ({ conversationId }) => {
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
