import {REACTION_TYPES, type ReactionSummary} from '@beacon/core';
import type {RealtimeClient} from '@beacon/realtime';
import {notifyManager, type QueryClient, type QueryKey} from '@tanstack/react-query';
import {chatKeys} from '../lib/chat';
import {notificationKeys} from '../lib/notifications';
import {LIVE_REFETCH_SPREAD_MS} from '../live/routing';
import {writeOverFetches} from '../posts/engagement/cacheWrites';
import {hasLocalChange, localChangesSettled} from '../posts/engagement/localChanges';
import {
  addMessage,
  applyEdit,
  applyRemoval,
  cachedMessage,
  forgetConversation,
  isConversationShown,
  loadExcerpt,
  mayBeUnread,
  messageArrived,
  messageReactionKey,
  patchMessage
} from './chatCache';

export interface ChatRoutingOptions {
  /** The signed-in person: their own messages (from any device) mean read, not unread. */
  readerId: string;
  /** Random numbers in [0, 1), for spreading refetches. `Math.random` by default. */
  random?: () => number;
}

/** Whether `summary` has these counts. */
function hasCounts(summary: ReactionSummary, counts: ReactionSummary['counts'], total: number) {
  return summary.total === total && REACTION_TYPES.every(type => summary.counts[type] === counts[type]);
}

/**
 * Keeps the chat caches in step with the realtime stream (Arcturus's three events, Eltanin's
 * `message.deleted`, and Bellatrix's edits and reactions), alongside live/routing.ts. A new message, which the event carries whole,
 * joins its conversation's cached messages and moves it to the top of the cached list with its
 * unread count: one more for someone else's message while the conversation isn't on screen, and
 * not for one deleted by the time it arrived. The Chat badge's counts are asked for again only
 * when that can change them. A message a moderator removed becomes a tombstone in its place
 * (`applyRemoval`); when it may have been unread, the conversation, the list and the badge are
 * loaded again, since the server no longer counts it. Changes to a group, and being added, have
 * what they're about loaded again; leaving or being removed drops the conversation. An edit puts
 * the new body in place, in quotes of the message and in the list's preview. Reaction counts come
 * for everyone and the reader's own reaction only to their own devices, so each keeps the other;
 * while the reader's own change to a message's reaction is on its way from this tab, the counts
 * wait for it, and the messages are loaded again if they still differ. After a `resync`, all of
 * chat is loaded again.
 *
 * Returns a function that stops routing.
 */
export function routeChatEvents(
  client: RealtimeClient,
  queryClient: QueryClient,
  {readerId, random = Math.random}: ChatRoutingOptions
): () => void {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let isStopped = false;

  /** Invalidates `queryKey` once after a random wait up to `spreadMs`, however often it's asked. */
  function invalidateSoon(queryKey: QueryKey, spreadMs: number) {
    const key = JSON.stringify(queryKey);
    if (timers.has(key)) return;
    timers.set(
      key,
      setTimeout(
        () => {
          timers.delete(key);
          void queryClient.invalidateQueries({queryKey, exact: true});
        },
        Math.floor(random() * spreadMs)
      )
    );
  }

  // The latest counts for a message whose reaction the reader is changing here, to check once
  // their change has settled.
  const checks = new Map<string, () => void>();

  const checkBadge = () =>
    invalidateSoon(notificationKeys.unreadCounts(), LIVE_REFETCH_SPREAD_MS.personal);

  /**
   * A message the reader may not have read was deleted, and the server no longer counts it.
   * Rather than guess (a replayed event, a count that stopped at "99+"), the badge is asked again,
   * and when the conversation is cached (`isCached`), it and the list are loaded again, spread out
   * since every member hears it.
   */
  function unreadMayHaveChanged(conversationId: string, isCached: boolean) {
    if (isCached) {
      const spread = LIVE_REFETCH_SPREAD_MS.content;
      invalidateSoon(chatKeys.list(), spread);
      invalidateSoon(chatKeys.conversation(conversationId), spread);
    }
    checkBadge();
  }

  const stops = [
    client.on('message.created', async ({conversationId, message}) => {
      const isOwn = message.author.id === readerId;
      const excerpt = await loadExcerpt(message);
      if (isStopped) return;
      const filters = [
        {queryKey: chatKeys.messages(conversationId), exact: true},
        {queryKey: chatKeys.list(), exact: true}
      ];
      await writeOverFetches(
        queryClient,
        filters,
        () => {
          let badgeMayChange = false;
          notifyManager.batch(() => {
            addMessage(queryClient, message);
            badgeMayChange = messageArrived(queryClient, message, {
              isOwn,
              isShown: isConversationShown(queryClient, conversationId),
              excerpt
            });
          });
          if (badgeMayChange) checkBadge();
        },
        {redoRefetches: true}
      );
    }),

    client.on('message.deleted', ({conversationId, messageId, deletedAt, removedByModerator}) => {
      const filters = [
        {queryKey: chatKeys.messages(conversationId), exact: true},
        {queryKey: chatKeys.list(), exact: true},
        {queryKey: chatKeys.conversation(conversationId), exact: true}
      ];
      void writeOverFetches(
        queryClient,
        filters,
        () => {
          // Asked just before the tombstone goes in, after the writes ahead of it.
          const wasUnread = mayBeUnread(queryClient, conversationId, messageId, readerId);
          applyRemoval(queryClient, conversationId, messageId, {deletedAt, removedByModerator});
          if (!isStopped && wasUnread !== false) {
            unreadMayHaveChanged(conversationId, wasUnread === true);
          }
        },
        {redoRefetches: true}
      );
    }),

    client.on('message.updated', ({conversationId, messageId, body, excerpt, editedAt}) => {
      const filters = [
        {queryKey: chatKeys.messages(conversationId), exact: true},
        {queryKey: chatKeys.list(), exact: true},
        {queryKey: chatKeys.conversation(conversationId), exact: true}
      ];
      void writeOverFetches(
        queryClient,
        filters,
        () => applyEdit(queryClient, conversationId, {messageId, body, excerpt, editedAt}),
        {redoRefetches: true}
      );
    }),

    client.on('message.reactions.changed', ({conversationId, messageId, counts, total}) => {
      const key = messageReactionKey(messageId);
      if (hasLocalChange(queryClient, key)) {
        // The reader's own change brings the counts as they were then; these may be newer.
        const isWaiting = checks.has(key);
        checks.set(key, () => {
          const message = cachedMessage(queryClient, conversationId, messageId);
          if (message && message.deletedAt === null && !hasCounts(message.reactions, counts, total)) {
            invalidateSoon(chatKeys.messages(conversationId), LIVE_REFETCH_SPREAD_MS.personal);
          }
        });
        if (!isWaiting) {
          void localChangesSettled(queryClient, key).then(() => {
            const check = checks.get(key);
            checks.delete(key);
            if (!isStopped) check?.();
          });
        }
        return;
      }
      const filters = [{queryKey: chatKeys.messages(conversationId), exact: true}];
      // A reload on its way (a resync's, say) may bring more than the counts: it's asked again.
      void writeOverFetches(
        queryClient,
        filters,
        () =>
          patchMessage(queryClient, conversationId, messageId, message =>
            message.deletedAt === null
              ? {...message, reactions: {...message.reactions, counts: {...counts}, total}}
              : message
          ),
        {redoRefetches: true}
      );
    }),

    client.on('message.own_reaction.changed', ({conversationId, messageId, reaction}) => {
      // A change made here shows its own answer.
      if (hasLocalChange(queryClient, messageReactionKey(messageId))) return;
      const filters = [{queryKey: chatKeys.messages(conversationId), exact: true}];
      void writeOverFetches(
        queryClient,
        filters,
        () =>
          patchMessage(queryClient, conversationId, messageId, message =>
            message.deletedAt === null && message.reactions.viewerReaction !== reaction
              ? {...message, reactions: {...message.reactions, viewerReaction: reaction}}
              : message
          ),
        {redoRefetches: true}
      );
    }),

    client.on('conversation.updated', ({conversationId}) => {
      // Every member's tabs hear it: those showing the conversation or the list load it again,
      // spread out; the rest when they next show it.
      const spread = LIVE_REFETCH_SPREAD_MS.content;
      invalidateSoon(chatKeys.conversation(conversationId), spread);
      invalidateSoon(chatKeys.members(conversationId), spread);
      invalidateSoon(chatKeys.list(), spread);
    }),

    client.on('conversation.membership.changed', ({conversationId, role}) => {
      if (role === null) {
        forgetConversation(queryClient, conversationId);
        checkBadge();
        return;
      }
      const spread = LIVE_REFETCH_SPREAD_MS.personal;
      invalidateSoon(chatKeys.list(), spread);
      invalidateSoon(chatKeys.conversation(conversationId), spread);
      invalidateSoon(chatKeys.members(conversationId), spread);
    }),

    client.onResync(() => {
      // What was missed can't be replayed. (Alioth's routing refreshes the unread counts.)
      void queryClient.invalidateQueries({queryKey: chatKeys.all});
    })
  ];

  return () => {
    isStopped = true;
    for (const stop of stops) stop();
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    checks.clear();
  };
}
