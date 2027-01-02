import {type Conversation, conversationTitle} from '@beacon/core';
import {chatHref} from '../lib/links';
import {roleLine} from '../lib/people';
import {plural} from '../lib/format';
import type {ConversationItem} from '../ui/chat';

/**
 * A conversation's last message as the list shows it: "You: …" for the reader's own, the author's
 * name first in a group ("Priya Raman: …"), the excerpt alone from the other person in a
 * one-to-one. Nothing when there's no message, or it has no text.
 */
export function excerptLine(conversation: Conversation, readerId: string): string | undefined {
  const last = conversation.lastMessage;
  if (!last?.excerpt) return undefined;
  if (last.author.id === readerId) return `You: ${last.excerpt}`;
  if (conversation.kind === 'group') return `${last.author.displayName}: ${last.excerpt}`;
  return last.excerpt;
}

/** A one-to-one's other person (the one member listed), or undefined for a group. */
export function otherPerson(conversation: Conversation) {
  return conversation.kind === 'direct' ? conversation.members[0] : undefined;
}

/**
 * A conversation as `ConversationList` shows it: a one-to-one with the other person's colour, a
 * group with its listed members (up to 5, those there longest first) and its size, for the
 * overlapping initials and their "+N".
 */
export function conversationItem(conversation: Conversation, readerId: string): ConversationItem {
  return {
    id: conversation.id,
    name: conversationTitle(conversation),
    avatarId: otherPerson(conversation)?.user.id,
    ...(conversation.kind === 'group' && {
      members: conversation.members.map(({user}) => ({id: user.id, name: user.displayName})),
      memberCount: conversation.memberCount
    }),
    excerpt: excerptLine(conversation, readerId),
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
