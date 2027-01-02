import {
  attachmentSummary,
  type Conversation,
  type ConversationMessagePreview,
  conversationTitle
} from '@beacon/core';
import {chatHref} from '../lib/links';
import {roleLine} from '../lib/people';
import {plural} from '../lib/format';
import type {ChatMessageDeletion, ConversationItem} from '../ui/chat';

/**
 * A conversation's last message as the list shows it: "You: …" for the reader's own, the author's
 * name first in a group ("Priya Raman: …"), the excerpt alone from the other person in a
 * one-to-one. A message with only attachments says so instead ("You: Attachment", "3
 * attachments": `@beacon/core`'s `attachmentSummary`, as the mobile app says it; the preview
 * counts them without their kinds, so it never says "Photo", which would change on the next
 * refresh). Nothing when there's no message, it has neither text nor attachments, or it was
 * deleted (the row says so: see `lastMessageDeletion`).
 */
export function excerptLine(conversation: Conversation, readerId: string): string | undefined {
  const last = conversation.lastMessage;
  if (!last || isDeleted(last)) return undefined;
  const text = last.excerpt ?? attachmentSummary(last.attachmentCount);
  if (!text) return undefined;
  if (last.author.id === readerId) return `You: ${text}`;
  if (conversation.kind === 'group') return `${last.author.displayName}: ${text}`;
  return text;
}

function isDeleted(preview: ConversationMessagePreview): boolean {
  return preview.deletedAt !== null || preview.removedByModerator;
}

/**
 * How the last message was deleted, when it was, for the row to say so ("Removed by a moderator")
 * in place of its excerpt. Without "You:" or the author's name: the words are Beacon's, not theirs.
 */
export function lastMessageDeletion(conversation: Conversation): ChatMessageDeletion | undefined {
  const last = conversation.lastMessage;
  if (!last || !isDeleted(last)) return undefined;
  return {deletedAt: last.deletedAt, removedByModerator: last.removedByModerator};
}

/** A one-to-one's other person (the one member listed), or undefined for a group. */
export function otherPerson(conversation: Conversation) {
  return conversation.kind === 'direct' ? conversation.members[0] : undefined;
}

/**
 * Who a conversation's avatar shows, in the list and its header (`ConversationAvatar`): a
 * one-to-one's other person, for their colour and photo; a group's listed members (up to 5, those
 * there longest first, never the reader) and its size, for the overlapping avatars and their "+N".
 */
export function conversationAvatar(
  conversation: Conversation
): Pick<ConversationItem, 'avatarId' | 'avatarPhoto' | 'members' | 'memberCount'> {
  return {
    avatarId: otherPerson(conversation)?.user.id,
    avatarPhoto: otherPerson(conversation)?.user.photo,
    ...(conversation.kind === 'group' && {
      members: conversation.members.map(({user}) => ({
        id: user.id,
        name: user.displayName,
        photo: user.photo
      })),
      memberCount: conversation.memberCount
    })
  };
}

/** A conversation as `ConversationList` shows it, its avatar as `conversationAvatar` has it. */
export function conversationItem(conversation: Conversation, readerId: string): ConversationItem {
  const deletion = lastMessageDeletion(conversation);
  return {
    id: conversation.id,
    name: conversationTitle(conversation),
    ...conversationAvatar(conversation),
    excerpt: excerptLine(conversation, readerId),
    ...(deletion && {lastMessageDeletion: deletion}),
    lastActivityAt: conversation.lastActivityAt,
    unreadCount: conversation.unreadCount,
    href: chatHref(conversation.id)
  };
}

/**
 * The line under a conversation's title: a one-to-one's job and department (or "Account
 * deactivated"), a group's number of people.
 */
export function conversationSubtitle(conversation: Conversation): string {
  const other = otherPerson(conversation);
  if (conversation.kind === 'group') return plural(conversation.memberCount, 'person', 'people');
  if (!other) return '';
  return other.active ? roleLine(other.user) : 'Account deactivated';
}
