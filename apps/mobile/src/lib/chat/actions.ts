// What the reader can do with a chat message (Bellatrix), without React: which actions its sheet and
// accessibility actions offer (core's `messageActions`, as the server decides, and Eltanin's
// `canReport`), the quote a reply shows while it's on its way, the words for asking first and for
// failures, what screen readers hear after the reader's own actions, and the "Who reacted" route. The
// web app (Atria) follows the same rules. Pure, so it can be unit-tested in Node.

import { canReport, chatExcerpt, messageActions, type Conversation, type ConversationMessage, type ConversationMessageQuote, type ReactionType } from '@beacon/core';
import type { ChatMessageActions } from '@beacon/ui-native';
import { endsSession, type ApiError } from '../api';
import { REACTION_LABELS, reactionCountsParam } from '../engagement/reactions';
import { apiErrorMessage, retryAfterText } from '../messages';
import { messageText } from './model';

/**
 * What the reader (`me`) may do with `message` at `now`: reply and react while they may send, edit
 * their own for 24 hours, delete their own at any time, and report someone else's (once it's there).
 * Nothing on a tombstone, nothing once they've left (`removed`), and nothing on a message still on
 * its way (`undefined`: it isn't on the server yet).
 */
export function chatMessageActions(
  message: ConversationMessage | undefined,
  conversation: Pick<Conversation, 'viewer'>,
  me: string,
  now: number,
  { removed = false }: { readonly removed?: boolean } = {},
): ChatMessageActions {
  if (message === undefined || removed) return {};
  if (message.removedByModerator) return { canReply: false, canReact: false, canEdit: false, canDelete: false, canReport: false };
  const reportable = canReport({ authorId: message.author.id, deletedAt: message.deletedAt, removedByModerator: message.removedByModerator }, me);
  return { ...messageActions(message, conversation, me, now), canReport: reportable };
}

/**
 * The quote a reply shows while it's on its way: the message it answers as the reader sees it, its
 * text as a plain excerpt (as the server makes quotes) and how many attachments it has. The server's
 * copy of the reply replaces it once sent.
 */
export function replyQuoteOf(message: ConversationMessage): ConversationMessageQuote {
  return { state: 'visible', id: message.id, author: message.author, excerpt: chatExcerpt(message.body), attachmentCount: message.attachments.length };
}

/**
 * The message the reaction picker is open for (`messageId`), while it can still be reacted to; undefined
 * once it's deleted, removed by a moderator or gone from the thread, so the picker closes and nothing
 * is sent.
 */
export function reactionPickerMessage(messages: ReadonlyMap<string, ConversationMessage>, messageId: string | null): ConversationMessage | undefined {
  const message = messageId === null ? undefined : messages.get(messageId);
  return message === undefined || message.deletedAt !== null || message.removedByModerator ? undefined : message;
}

/** What Copy text copies: a message's plain text (from its Beacon Markdown); null when it has none, as a tombstone. */
export function copyableText(body: string | undefined): string | null {
  const text = body === undefined ? '' : messageText(body);
  return text.trim() === '' ? null : text;
}

/** Deleting asks first, in the platform's alert. */
export const DELETE_MESSAGE_COPY = {
  title: 'Delete message?',
  message: 'Everyone in this conversation will see that a message was deleted.',
  confirm: 'Delete',
  cancel: 'Cancel',
} as const;

/** Cancelling an edit that changed the text asks first. */
export const DISCARD_EDIT_COPY = { title: 'Discard changes?', confirm: 'Discard', cancel: 'Keep editing' } as const;

/** What screen readers hear once the reader's own action has gone through. */
export const ACTION_ANNOUNCEMENTS = {
  deleted: 'Message deleted',
  edited: 'Message edited',
  copied: 'Copied.',
} as const;

/** What screen readers hear when the reader reacts: "Reacted with Love", or "Reaction removed". */
export function reactionAnnouncement(reaction: ReactionType | null): string {
  return reaction === null ? 'Reaction removed' : `Reacted with ${REACTION_LABELS[reaction]}`;
}

export type MessageAction = 'edit' | 'delete' | 'react';

const FAILURE_TITLES: Readonly<Record<MessageAction, string>> = {
  edit: 'Your changes weren’t saved',
  delete: 'The message wasn’t deleted',
  react: 'Your reaction wasn’t saved',
};

/**
 * The platform alert for an action that failed: what didn't happen, and why, in the server's words
 * when it refused ("Messages can be edited for 24 hours after they're sent."). Null once the session
 * has ended (sign-in is already showing).
 */
export function actionFailure(action: MessageAction, error: ApiError): { readonly title: string; readonly message: string } | null {
  if (endsSession(error)) return null;
  const title = FAILURE_TITLES[action];
  if (error.kind === 'http') {
    if (error.code === 'rate_limited' || error.status === 429) return { title, message: `You’re doing that quickly. ${retryAfterText(error.retryAfterSeconds)}` };
    if (error.code === 'forbidden' && error.detail !== null) return { title, message: error.detail };
    if (error.code === 'not_found') return { title, message: 'This message isn’t available any more.' };
    const problem = error.fieldErrors.find((entry) => entry.field === 'body');
    if (error.code === 'validation_failed' && problem !== undefined) return { title, message: problem.message };
  }
  const reason = apiErrorMessage(error);
  return { title, message: `${reason.title}. ${reason.detail}` };
}

/** "Who reacted" to a message: the route, with the counts people used for its filters. */
export function reactionsRoute(conversationId: string, message: ConversationMessage) {
  return {
    pathname: '/chat/[id]/reactions' as const,
    params: { id: conversationId, message: message.id, counts: reactionCountsParam(message.reactions) },
  };
}
