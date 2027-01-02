// What the conversation's composer is doing (Bellatrix), without React: writing a new message,
// replying to one (the reply bar), or editing one of the reader's own (edit mode, and whether it's
// saving). One at a time; a message deleted or gone while it's replied to or edited ends the mode.
// While a message is edited, no message offers Reply or Edit, so the edit can't be lost to another
// mode; a save's answer ends only the edit it belongs to. What the kit's ChatComposer is given for
// each, and the reply the outbox sends. Pure, so it can be unit-tested in Node.

import { attachmentSummary, type ConversationMessage } from '@beacon/core';
import type { ChatComposerEdit, ChatComposerReply, ChatMessageActions } from '@beacon/ui-native';
import { replyQuoteOf } from './actions';
import { messageText } from './model';
import { REPLY_TARGET_DELETED, type PendingReply } from './outbox';

export type ComposeMode =
  | { readonly kind: 'new' }
  | { readonly kind: 'reply'; readonly messageId: string }
  | { readonly kind: 'edit'; readonly messageId: string; readonly saving: boolean };

export type ComposeAction =
  | { readonly type: 'reply'; readonly messageId: string }
  | { readonly type: 'edit'; readonly messageId: string }
  /** The edit of `messageId` is on its way. */
  | { readonly type: 'saving'; readonly messageId: string }
  /** It didn't go through: still editing it, ready to save again. */
  | { readonly type: 'save-failed'; readonly messageId: string }
  /** It's saved: back to a new message, if that edit is still the mode (it may have been cancelled meanwhile). */
  | { readonly type: 'saved'; readonly messageId: string }
  /** Sent or cancelled: back to a new message. */
  | { readonly type: 'done' };

const WRITING: ComposeMode = { kind: 'new' };

export function composeModeReducer(mode: ComposeMode, action: ComposeAction): ComposeMode {
  switch (action.type) {
    case 'reply':
      return { kind: 'reply', messageId: action.messageId };
    case 'edit':
      return { kind: 'edit', messageId: action.messageId, saving: false };
    case 'saving':
      return isEditing(mode, action.messageId) && !mode.saving ? { ...mode, saving: true } : mode;
    case 'save-failed':
      return isEditing(mode, action.messageId) && mode.saving ? { ...mode, saving: false } : mode;
    case 'saved':
      return isEditing(mode, action.messageId) ? WRITING : mode;
    case 'done':
      return mode.kind === 'new' ? mode : WRITING;
  }
}

function isEditing(mode: ComposeMode, messageId: string): mode is Extract<ComposeMode, { kind: 'edit' }> {
  return mode.kind === 'edit' && mode.messageId === messageId;
}

/**
 * What a message offers while the composer is in `mode`: no Reply or Edit while a message is edited
 * (either would put the edit aside, and its changes with it); everything `actions` allows otherwise.
 */
export function actionsWhileComposing(actions: ChatMessageActions, mode: ComposeMode): ChatMessageActions {
  return mode.kind === 'edit' ? { ...actions, canReply: false, canEdit: false } : actions;
}

/** The mode, ended when the message it's about was deleted or isn't loaded any more. */
export function checkedComposeMode(mode: ComposeMode, messages: ReadonlyMap<string, ConversationMessage>): ComposeMode {
  if (mode.kind === 'new') return mode;
  const message = messages.get(mode.messageId);
  return message === undefined || message.deletedAt !== null || message.removedByModerator ? WRITING : mode;
}

/**
 * What the reader is told when `stored`, the mode as it was, has ended by itself: the message they
 * were replying to was deleted (the reply bar closes; what they wrote stays). Null otherwise, and for
 * a message that's just no longer loaded.
 */
export function endedModeNotice(stored: ComposeMode, messages: ReadonlyMap<string, ConversationMessage>): string | null {
  if (stored.kind !== 'reply') return null;
  const message = messages.get(stored.messageId);
  return message !== undefined && (message.deletedAt !== null || message.removedByModerator) ? REPLY_TARGET_DELETED : null;
}

/**
 * The reply bar: who the reply answers ("yourself" for the reader's own message) and what they said,
 * in plain text, or what its attachments are. Null while not replying.
 */
export function composerReply(mode: ComposeMode, messages: ReadonlyMap<string, ConversationMessage>, myId: string | null): Omit<ChatComposerReply, 'onCancel'> | null {
  if (mode.kind !== 'reply') return null;
  const message = messages.get(mode.messageId);
  if (message === undefined) return null;
  const text = messageText(message.body).replace(/\s+/g, ' ').trim() || (attachmentSummary(message.attachments.length, message.attachments.map((attachment) => attachment.kind)) ?? '');
  return { key: message.id, authorName: message.author.id === myId ? 'yourself' : message.author.displayName, text };
}

/** Edit mode: the message's own text (Beacon Markdown, as it was sent), and whether it may be emptied. Null while not editing. */
export function composerEdit(mode: ComposeMode, messages: ReadonlyMap<string, ConversationMessage>): Omit<ChatComposerEdit, 'onSave' | 'onCancel'> | null {
  if (mode.kind !== 'edit') return null;
  const message = messages.get(mode.messageId);
  if (message === undefined) return null;
  return { key: message.id, text: message.body, allowEmpty: message.attachments.length > 0, isSaving: mode.saving };
}

/** The message a reply being sent answers, with its quote to show while it goes; null while not replying. */
export function pendingReplyOf(mode: ComposeMode, messages: ReadonlyMap<string, ConversationMessage>): PendingReply | null {
  if (mode.kind !== 'reply') return null;
  const message = messages.get(mode.messageId);
  return message === undefined ? null : { id: message.id, quote: replyQuoteOf(message) };
}
