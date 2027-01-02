// What the realtime stream's chat events mean for an open conversation, as the chat routing
// (routing.ts) tells it: a message to add, a message removed or edited, reactions, the conversation
// as it is now or that it changed, that the reader is no longer in it, and `resync`. And which
// conversations are on screen, so messages there aren't counted as unread. Pure, so it can be
// unit-tested in Node.

import type { Conversation, ConversationMessage, ReactionSummary, ReactionType } from '@beacon/core';
import type { MessageEdit, MessageRemoval } from './model';

export type ChatSignal =
  /** A message was sent (by anyone, the reader included, from any device). */
  | { readonly type: 'message'; readonly message: ConversationMessage }
  /** A message was deleted (by its author, or a moderator removed it): it becomes a tombstone in its place. */
  | { readonly type: 'removal'; readonly conversationId: string; readonly messageId: string; readonly removal: MessageRemoval }
  /** A message's body was edited (Bellatrix): it, and quotes of it, show the new text. */
  | { readonly type: 'edit'; readonly conversationId: string; readonly edit: MessageEdit }
  /** The reactions to a message now, from everyone, without the reader's own. */
  | { readonly type: 'reactions'; readonly conversationId: string; readonly messageId: string; readonly counts: ReactionSummary['counts']; readonly total: number }
  /** The reader's own reaction to a message, set on another of their devices (null: taken back). */
  | { readonly type: 'ownReaction'; readonly conversationId: string; readonly messageId: string; readonly reaction: ReactionType | null }
  /** The conversation was fetched again after it changed: its name, people or what the reader may do. */
  | { readonly type: 'conversation'; readonly conversation: Conversation }
  /**
   * The conversation changed (renamed, or its people or their roles), said at once whether or not the
   * app knows it: a screen showing its people fetches them again (Bellatrix).
   */
  | { readonly type: 'updated'; readonly conversationId: string }
  /** The reader left or was removed: nothing more of it reaches them. */
  | { readonly type: 'removed'; readonly conversationId: string }
  /** What was missed can't be replayed: an open conversation looks again. */
  | { readonly type: 'resync' };

export interface ChatSignals {
  emit(signal: ChatSignal): void;
  /** Returns the unsubscribe function. */
  subscribe(listener: (signal: ChatSignal) => void): () => void;
}

export function createChatSignals(): ChatSignals {
  const listeners = new Set<(signal: ChatSignal) => void>();
  return {
    emit(signal) {
      // A listener that unsubscribes while handling a signal doesn't skip the others.
      for (const listener of [...listeners]) listener(signal);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The app's one channel. */
export const chatSignals: ChatSignals = createChatSignals();

/** The conversations on screen: a conversation's screen holds its ID while it's focused. */
export interface OpenConversations {
  /** Returns the function that lets go. */
  hold(conversationId: string): () => void;
  isOpen(conversationId: string): boolean;
}

export function createOpenConversations(): OpenConversations {
  // Counted, so the same conversation on two screens of the stack stays open until both let go.
  const held = new Map<string, number>();
  return {
    hold(conversationId) {
      held.set(conversationId, (held.get(conversationId) ?? 0) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const count = (held.get(conversationId) ?? 1) - 1;
        if (count <= 0) held.delete(conversationId);
        else held.set(conversationId, count);
      };
    },
    isOpen: (conversationId) => held.has(conversationId),
  };
}

/** The app's one registry. */
export const openConversations: OpenConversations = createOpenConversations();
