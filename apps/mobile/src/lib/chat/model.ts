// What the chat screens show, without React: a conversation as the list's row, the server's messages
// as Aston's ChatThread takes them (with the outbox's after them), and the thread's messages as pages
// and live messages arrive; the header's menu, an empty thread's words and a person's line in People.
// Pure, so it can be unit-tested in Node. The web app (Atria) follows the same rules.

import {
  attachmentSummary,
  beaconMarkdownPlainText,
  conversationTitle,
  memberHistoryLine,
  parseBeaconMarkdown,
  threadStartNote,
  type Attachment,
  type Conversation,
  type ConversationMember,
  type ConversationMessage,
  type ConversationMessagePreview,
  type ConversationMessagesPage,
  type UserSummary,
} from '@beacon/core';
import type { AvatarGroupPerson, AvatarPhoto, ChatMessage, ChatMessageDeletion, ChatMessageStatus } from '@beacon/ui-native';
import type { PhotoSource } from '../media/urls';
import { jobLine } from '../profile';
import { messageAttachmentSummary } from './attachments';

/**
 * The largest avatar chat shows, in points (a one-to-one's row; the thread's and its header's are
 * 32 and a group's 20), for the variant of people's photos: the 128 px `thumb` suits them all.
 */
const CHAT_AVATAR_PT = 40;

/** IDs are UUIDv7s, the same length in lowercase hex, so they sort in time order as text. */
export function isNewerId(a: string, b: string | null | undefined): boolean {
  return b === null || b === undefined || a > b;
}

/** What ConversationListItem shows for a conversation. */
export interface ConversationRow {
  readonly id: string;
  /** Its name, or its people's ("Ada Lovelace and Bo Diddley"). */
  readonly name: string;
  /** A one-to-one's other person, whose initials take their colour; undefined for a group. */
  readonly avatarId: string | undefined;
  /** A one-to-one's other person's photo, over their initials (null without one); undefined for a group. */
  readonly avatarPhoto: AvatarPhoto | null | undefined;
  /**
   * A group's other members as the server lists them (up to 5, those there longest first), whose
   * avatars the row overlaps; undefined for a one-to-one.
   */
  readonly members: readonly AvatarGroupPerson[] | undefined;
  /** A group's number of people, the reader included, for its avatars' "+N"; undefined for a one-to-one. */
  readonly memberCount: number | undefined;
  /**
   * The last message: "You: …" for your own, "Ada Lovelace: …" for someone else's in a group. One of
   * attachments only says what they are ("Attachment", "3 attachments": the list has only the count).
   */
  readonly excerpt: string | null;
  /**
   * How the last message was deleted, when it was: the row says so ("Removed by a moderator") in
   * place of the excerpt, which is null, without "You:" or the author's name (the words are
   * Beacon's, not theirs). Undefined for a message that's there.
   */
  readonly lastMessageDeletion: ChatMessageDeletion | undefined;
  readonly lastActivityAt: string;
  readonly unreadCount: number;
}

/** Who a conversation's avatar shows: the fields of `ConversationRow` that the kit's `ConversationAvatar` takes. */
export type ConversationAvatarFields = Pick<ConversationRow, 'avatarId' | 'avatarPhoto' | 'members' | 'memberCount'>;

/**
 * Who a conversation's avatar shows, in the list and the thread's header: a one-to-one's other
 * person, for their colour and photo; a group's listed members (up to 5, those there longest first,
 * never the reader) and its size, for the overlapping avatars and their "+N". `photoSource` loads
 * people's photos (the app's `usePhotoSource`); without it, initials.
 */
export function conversationAvatar(conversation: Conversation, photoSource?: PhotoSource): ConversationAvatarFields {
  const isGroup = conversation.kind === 'group';
  const photo = (user: UserSummary | undefined) => photoSource?.(user?.photo, CHAT_AVATAR_PT) ?? null;
  return {
    avatarId: isGroup ? undefined : conversation.members[0]?.user.id,
    avatarPhoto: isGroup ? undefined : photo(conversation.members[0]?.user),
    members: isGroup ? conversation.members.map(({ user }) => ({ id: user.id, name: user.displayName, photo: photo(user) })) : undefined,
    memberCount: isGroup ? conversation.memberCount : undefined,
  };
}

/**
 * The widest the thread's header title (its avatar and name) may be: the window less the back
 * button and "More actions" on both sides, as iOS centres the title between them (each a touch
 * target, `touchTarget`, with the header's `inset`), so a long name ends in "…" instead of running
 * under them.
 */
export function headerTitleMaxWidth(windowWidth: number, touchTarget: number, inset: number): number {
  return Math.max(0, windowWidth - 2 * (touchTarget + inset));
}

/** `photoSource` loads people's photos (the app's `usePhotoSource`); without it, rows show initials. */
export function conversationRow(conversation: Conversation, myId: string | null, photoSource?: PhotoSource): ConversationRow {
  return {
    id: conversation.id,
    name: conversationTitle(conversation),
    ...conversationAvatar(conversation, photoSource),
    excerpt: previewText(conversation, myId),
    lastMessageDeletion: lastMessageDeletion(conversation),
    lastActivityAt: conversation.lastActivityAt,
    unreadCount: conversation.unreadCount,
  };
}

function isDeleted(preview: ConversationMessagePreview): boolean {
  return preview.deletedAt !== null || preview.removedByModerator;
}

function lastMessageDeletion(conversation: Conversation): ChatMessageDeletion | undefined {
  const last = conversation.lastMessage;
  if (last === null || !isDeleted(last)) return undefined;
  return { deletedAt: last.deletedAt, removedByModerator: last.removedByModerator };
}

function previewText(conversation: Conversation, myId: string | null): string | null {
  const last = conversation.lastMessage;
  if (last === null || isDeleted(last)) return null;
  const text = last.excerpt?.trim() || (attachmentSummary(last.attachmentCount) ?? '');
  if (text === '') return null;
  if (last.author.id === myId) return `You: ${text}`;
  return conversation.kind === 'group' ? `${last.author.displayName}: ${text}` : text;
}

/** A message's plain text, as a reader sees it: for labels, announcements and previews. */
export function messageText(body: string): string {
  return beaconMarkdownPlainText(parseBeaconMarkdown(body));
}

// Each message is converted (and its Markdown parsed) once, not on every render, so rows already
// shown keep the same object and aren't drawn again when a message arrives. Again for another
// reader, or another session's photos (a new token).
const converted = new WeakMap<object, { readonly myId: string | null; readonly photoSource: PhotoSource | undefined; readonly message: ChatMessage }>();

function once(source: object, myId: string | null, photoSource: PhotoSource | undefined, convert: () => ChatMessage): ChatMessage {
  const known = converted.get(source);
  if (known !== undefined && known.myId === myId && known.photoSource === photoSource) return known.message;
  const message = convert();
  converted.set(source, { myId, photoSource, message });
  return message;
}

/**
 * A server message as the thread takes it. The reader's own are `sent`. One with attachments says
 * what they are ("Photo"). A deleted one says how, for its tombstone, and has no text or attachments.
 * Someone else's carries their photo, for the avatar beside it, when `photoSource` can load it.
 */
export function toChatMessage(message: ConversationMessage, myId: string | null, photoSource?: PhotoSource): ChatMessage {
  return once(message, myId, photoSource, () => {
    const isOwn = message.author.id === myId;
    const { deletedAt, removedByModerator } = message;
    const isDeleted = deletedAt !== null || removedByModerator;
    const summary = isDeleted ? undefined : messageAttachmentSummary(message.attachments);
    const authorPhoto = isOwn ? null : (photoSource?.(message.author.photo, CHAT_AVATAR_PT) ?? null);
    return {
      id: message.id,
      authorId: message.author.id,
      authorName: message.author.displayName,
      ...(authorPhoto !== null ? { authorPhoto } : {}),
      text: isDeleted ? '' : messageText(message.body),
      sentAt: message.createdAt,
      isOwn,
      ...(isOwn ? { status: 'sent' as const } : {}),
      ...(isDeleted ? { deletedAt, removedByModerator } : {}),
      ...(summary !== undefined ? { attachmentSummary: summary } : {}),
    };
  });
}

/** A message on its way from the outbox (or that failed to go). */
export interface PendingChatMessage {
  /** Its id in the thread until the server's message takes its place. */
  readonly localId: string;
  readonly body: string;
  /** Uploads going with it, shown with it while it goes. */
  readonly attachments?: readonly Attachment[];
  /** When it was written (ISO 8601). */
  readonly createdAt: string;
  readonly status: Extract<ChatMessageStatus, 'sending' | 'failed'>;
}

export interface Reader {
  readonly id: string;
  readonly displayName: string;
}

/**
 * The thread's messages, oldest first: the server's, then the outbox's still on their way or failed,
 * in the order they were written.
 */
export function threadMessages(
  messages: readonly ConversationMessage[],
  pending: readonly PendingChatMessage[],
  reader: Reader | null,
  photoSource?: PhotoSource,
): ChatMessage[] {
  const myId = reader?.id ?? null;
  const shown = messages.map((message) => toChatMessage(message, myId, photoSource));
  for (const entry of pending) {
    shown.push(
      // The reader's own: no avatar, so no photo.
      once(entry, myId, undefined, () => {
        const summary = messageAttachmentSummary(entry.attachments ?? []);
        return {
          id: entry.localId,
          authorId: myId ?? '',
          authorName: reader?.displayName ?? '',
          text: messageText(entry.body),
          sentAt: entry.createdAt,
          isOwn: true,
          status: entry.status,
          ...(summary !== undefined ? { attachmentSummary: summary } : {}),
        };
      }),
    );
  }
  return shown;
}

// The thread's messages

export interface ThreadMessages {
  /** The server's messages loaded, oldest first. */
  readonly messages: readonly ConversationMessage[];
  /** For the page before the oldest loaded; null when it's the first the reader can see. */
  readonly olderCursor: string | null;
}

/** A message added at the end (a live one, or one just sent); the same list when it's there already. */
export function appendMessage(messages: readonly ConversationMessage[], message: ConversationMessage): readonly ConversationMessage[] {
  return messages.some((shown) => shown.id === message.id) ? messages : [...messages, message];
}

/** How a message was deleted: when, and whether a moderator removed it. */
export interface MessageRemoval {
  readonly deletedAt: string;
  readonly removedByModerator: boolean;
}

/** `message` deleted: a tombstone in its place, its author and time kept and its body and attachments gone. */
export function tombstoneOf(message: ConversationMessage, removal: MessageRemoval): ConversationMessage {
  return { ...message, body: '', attachments: [], deletedAt: removal.deletedAt, removedByModerator: removal.removedByModerator };
}

/**
 * The thread's messages with `messageId` as a tombstone, in its place (so far only a moderator's
 * removal, Eltanin); the same list when it isn't there, or was deleted already.
 */
export function messagesWithRemoval(
  messages: readonly ConversationMessage[],
  messageId: string,
  removal: MessageRemoval,
): readonly ConversationMessage[] {
  const isLive = (message: ConversationMessage) => message.id === messageId && message.deletedAt === null;
  if (!messages.some(isLive)) return messages;
  return messages.map((message) => (isLive(message) ? tombstoneOf(message, removal) : message));
}

/** A page of older messages put above those loaded, skipping any already there. */
export function prependOlder(thread: ThreadMessages, page: ConversationMessagesPage): ThreadMessages {
  const loaded = new Set(thread.messages.map((message) => message.id));
  return { messages: [...page.items.filter((message) => !loaded.has(message.id)), ...thread.messages], olderCursor: page.olderCursor };
}

/**
 * The newest page fetched again (a check, or after `resync`), merged into what's loaded. When it
 * reaches the messages loaded, the older ones stay above it; when it doesn't, it takes their place
 * (with its own `olderCursor`), so there's never a gap. Messages that arrived live after the page was
 * made stay at the end; loaded messages within the page's span that it doesn't have are gone.
 */
export function mergeNewest(thread: ThreadMessages, page: ConversationMessagesPage): ThreadMessages {
  const first = page.items[0];
  const last = page.items[page.items.length - 1];
  if (first === undefined || last === undefined) return { messages: [], olderCursor: null };
  const inPage = new Set(page.items.map((message) => message.id));
  const index = thread.messages.findIndex((message) => message.id === first.id);
  const older = index === -1 ? [] : thread.messages.slice(0, index);
  const newer = thread.messages.filter((message) => !inPage.has(message.id) && isNewerId(message.id, last.id));
  return { messages: [...older, ...page.items, ...newer], olderCursor: index === -1 ? page.olderCursor : thread.olderCursor };
}

/**
 * The `lastReadMessageId` to give the thread, captured when the conversation first loads: the last
 * message read, but only if something was unread then. Otherwise undefined, so the first message that
 * arrives while it's open doesn't get an "Unread messages" line.
 */
export function lastReadAtOpen(conversation: Pick<Conversation, 'unreadCount' | 'lastReadMessageId'>): string | undefined {
  return conversation.unreadCount > 0 ? (conversation.lastReadMessageId ?? undefined) : undefined;
}

/** What a conversation's header menu offers, in order. */
export type ConversationMenuItem = 'profile' | 'people' | 'add-people' | 'leave';

/**
 * The header menu: the other person's profile in a one-to-one; in a group, People, then "Add people"
 * for its admins (Bellatrix) and "Leave conversation…", neither once the reader is no longer in it.
 */
export function conversationMenuItems(conversation: Pick<Conversation, 'kind' | 'members' | 'viewer'>, removed: boolean): ConversationMenuItem[] {
  if (conversation.kind === 'direct') return conversation.members.length > 0 ? ['profile'] : [];
  const items: ConversationMenuItem[] = ['people'];
  if (conversation.viewer.canManageMembers && !removed) items.push('add-people');
  if (conversation.viewer.canLeave && !removed) items.push('leave');
  return items;
}

/**
 * A person's line in People: their job, then who added them and what was chosen (Bellatrix), as
 * "Engineer · R&D · Added by Ada Lovelace · Chat history shared". Null when there's neither.
 */
export function memberDescription(member: ConversationMember, myId: string | null | undefined): string | null {
  const parts = [jobLine(member.user), memberHistoryLine(member, myId ?? '')].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** A thread with no messages: someone added with only new messages is told what they can read. */
export function emptyThreadText(conversation: Pick<Conversation, 'viewer'>): { readonly title: string; readonly description: string } {
  const note = threadStartNote(conversation);
  return { title: 'No messages yet', description: note === null ? 'Write the first one below.' : `${note}. Write one below.` };
}
