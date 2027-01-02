// Chat records for tests: people, conversations and messages, each a fresh object with the fields a
// test cares about set. Only tests import this file.

import type { Attachment, Conversation, ConversationMember, ConversationMessage, ReactionSummary, UserSummary } from '@beacon/core';

export const me: UserSummary = { id: 'u-me', displayName: 'Mo Reader', jobTitle: null, department: null, photo: null };
export const ada: UserSummary = { id: 'u-ada', displayName: 'Ada Lovelace', jobTitle: 'Engineer', department: 'R&D', photo: null };
export const bo: UserSummary = { id: 'u-bo', displayName: 'Bo Diddley', jobTitle: null, department: null, photo: null };
export const cy: UserSummary = { id: 'u-cy', displayName: 'Cy Twombly', jobTitle: null, department: null, photo: null };

export function member(user: UserSummary, overrides: Partial<ConversationMember> = {}): ConversationMember {
  return { user, role: 'member', joinedAt: '2027-01-01T08:00:00Z', active: true, history: 'from_start', addedBy: null, ...overrides };
}

/** A UUIDv7-shaped id that sorts by `n`, as the server's do. */
export function messageId(n: number): string {
  return `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
}

/** An image on a message, as the server (or an upload's answer) gives it. */
export function photo(id: string, altText = ''): Attachment {
  return {
    id,
    kind: 'image',
    name: `${id}.jpg`,
    contentType: 'image/jpeg',
    size: 120_000,
    width: 1600,
    height: 1200,
    animated: false,
    placeholder: null,
    altText,
    urls: { full: `/api/v1/media/${id}/full`, large: `/api/v1/media/${id}/large`, thumb: `/api/v1/media/${id}/thumb` },
  };
}

/** A file on a message. */
export function file(id: string, name = `${id}.pdf`): Attachment {
  return {
    id,
    kind: 'file',
    name,
    contentType: 'application/pdf',
    size: 2_300_000,
    width: null,
    height: null,
    animated: false,
    placeholder: null,
    altText: '',
    urls: { full: `/api/v1/media/${id}/full`, large: null, thumb: null },
  };
}

export function message(n: number, author: UserSummary = ada, overrides: Partial<ConversationMessage> = {}): ConversationMessage {
  const minute = String(n % 60).padStart(2, '0');
  return {
    id: messageId(n),
    conversationId: 'k-1',
    author,
    body: `Message ${n}`,
    attachments: [],
    replyTo: null,
    reactions: noMessageReactions(),
    createdAt: `2027-01-01T10:${minute}:00Z`,
    editedAt: null,
    deletedAt: null,
    removedByModerator: false,
    ...overrides,
  };
}

/** A message's reactions when there are none. */
export function noMessageReactions(): ReactionSummary {
  return {
    counts: { like: 0, love: 0, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0 },
    total: 0,
    viewerReaction: null,
  };
}

export function directConversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: 'k-1',
    kind: 'direct',
    name: null,
    members: [member(ada)],
    memberCount: 2,
    lastMessage: null,
    unreadCount: 0,
    lastReadMessageId: null,
    receipt: null,
    mentioned: false,
    createdAt: '2027-01-01T08:00:00Z',
    lastActivityAt: '2027-01-01T08:00:00Z',
    viewer: { canSend: true, canRename: false, canManageMembers: false, canLeave: false, history: 'from_start' },
    ...overrides,
  };
}

export function groupConversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: 'k-2',
    kind: 'group',
    name: 'Design team',
    members: [member(ada), member(bo)],
    memberCount: 3,
    lastMessage: null,
    unreadCount: 0,
    lastReadMessageId: null,
    receipt: null,
    mentioned: false,
    createdAt: '2027-01-01T08:00:00Z',
    lastActivityAt: '2027-01-01T08:00:00Z',
    viewer: { canSend: true, canRename: false, canManageMembers: false, canLeave: true, history: 'from_start' },
    ...overrides,
  };
}

/** A conversation whose last message is `last`, as the list shows it. */
export function withLastMessage(conversation: Conversation, last: ConversationMessage, unreadCount = 0): Conversation {
  return {
    ...conversation,
    lastMessage: {
      id: last.id,
      author: last.author,
      excerpt: last.body,
      attachmentCount: last.attachments.length,
      createdAt: last.createdAt,
      deletedAt: last.deletedAt,
      removedByModerator: last.removedByModerator,
    },
    lastActivityAt: last.createdAt,
    unreadCount,
  };
}
