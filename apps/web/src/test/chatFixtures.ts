import type {
  Conversation,
  ConversationMember,
  ConversationMessage,
  ConversationMessagesPage,
  ConversationsPage,
  User,
  UserSummary
} from '@beacon/core';
import {admin, member, owner, summaryOf} from './fixtures';

// Chat (Arcturus), built on fixtures.ts. The signed-in person is the owner, Maya Lindqvist.

/** Conversation IDs: a higher `n` is a newer one. */
export function conversationId(n: number): string {
  return `0190a5d6-0000-7000-c000-${String(n).padStart(12, '0')}`;
}

/** Message IDs grow with `n`, as UUIDv7s grow with time: a higher `n` is a newer one. */
export function messageId(n: number): string {
  return `0190a5d7-0000-7000-d000-${String(n).padStart(12, '0')}`;
}

/** When message `n` was sent: a minute apart, on 1 January 2027 from 09:00 UTC. */
export function messageTime(n: number): string {
  return new Date(Date.UTC(2027, 0, 1, 9, n)).toISOString();
}

export function memberOf(
  user: User | UserSummary,
  fields: Partial<ConversationMember> = {}
): ConversationMember {
  return {
    user: 'email' in user ? summaryOf(user) : user,
    role: 'member',
    joinedAt: '2026-12-31T09:00:00Z',
    active: true,
    history: 'from_start',
    addedBy: null,
    ...fields
  };
}

/** Message `n` in conversation 1, by Theo Mensah, unless `fields` say otherwise. */
export function messageFixture(
  n: number,
  fields: Partial<ConversationMessage> = {}
): ConversationMessage {
  return {
    id: messageId(n),
    conversationId: conversationId(1),
    author: summaryOf(member),
    body: `Message number ${n}`,
    attachments: [],
    replyTo: null,
    reactions: {
      counts: {like: 0, love: 0, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0},
      total: 0,
      viewerReaction: null
    },
    createdAt: messageTime(n),
    editedAt: null,
    deletedAt: null,
    removedByModerator: false,
    ...fields
  };
}

/** `count` messages, oldest first, numbered from `first`. */
export function messagesFixture(
  count: number,
  first = 1,
  fields: Partial<ConversationMessage> = {}
): ConversationMessage[] {
  return Array.from({length: count}, (_, index) => messageFixture(first + index, fields));
}

export function messagesPageFixture(
  items: ConversationMessage[],
  olderCursor: string | null = null
): ConversationMessagesPage {
  return {items, olderCursor};
}

/** The owner's one-to-one with Theo Mensah (conversation 1), with message 1 as its last. */
export function directFixture(n = 1, fields: Partial<Conversation> = {}): Conversation {
  return {
    id: conversationId(n),
    kind: 'direct',
    name: null,
    members: [memberOf(member)],
    memberCount: 2,
    lastMessage: {
      id: messageId(1),
      author: summaryOf(member),
      excerpt: 'Message number 1',
      attachmentCount: 0,
      createdAt: messageTime(1),
      deletedAt: null,
      removedByModerator: false
    },
    unreadCount: 0,
    lastReadMessageId: messageId(1),
    receipt: null,
    mentioned: false,
    createdAt: '2026-12-31T09:00:00Z',
    lastActivityAt: messageTime(1),
    viewer: {
      canSend: true,
      canRename: false,
      canManageMembers: false,
      canLeave: false,
      history: 'from_start'
    },
    ...fields
  };
}

/** "Design team": the owner (its admin), Priya Raman and Theo Mensah. */
export function groupChatFixture(n = 2, fields: Partial<Conversation> = {}): Conversation {
  return {
    id: conversationId(n),
    kind: 'group',
    name: 'Design team',
    members: [memberOf(admin), memberOf(member)],
    memberCount: 3,
    lastMessage: {
      id: messageId(2),
      author: summaryOf(admin),
      excerpt: 'The new icons are in',
      attachmentCount: 0,
      createdAt: messageTime(2),
      deletedAt: null,
      removedByModerator: false
    },
    unreadCount: 0,
    lastReadMessageId: messageId(2),
    receipt: null,
    mentioned: false,
    createdAt: '2026-12-31T09:00:00Z',
    lastActivityAt: messageTime(2),
    viewer: {
      canSend: true,
      canRename: true,
      canManageMembers: true,
      canLeave: true,
      history: 'from_start'
    },
    ...fields
  };
}

export function conversationsPageFixture(
  items: Conversation[],
  nextCursor: string | null = null
): ConversationsPage {
  return {items, nextCursor};
}

export {admin, member, owner};
