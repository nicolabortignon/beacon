import { describe, expect, it } from 'vitest';
import type { components } from '@beacon/api';
import contract from '../../../contracts/openapi.json?raw';
import {
  CHAT_HISTORIES,
  CHAT_LIMITS,
  CHAT_ROLES,
  CONVERSATION_KINDS,
  QUOTE_STATES,
  cannotSendReason,
  conversationTitle,
  messageActions,
  type Conversation,
  type ConversationMember,
} from './chat';
import { MEDIA_LIMITS } from './media';

const person = (displayName: string, active = true): ConversationMember => ({
  user: { id: `u-${displayName}`, displayName, jobTitle: null, department: null, photo: null },
  role: 'member',
  joinedAt: '2027-01-01T09:00:00Z',
  active,
  history: 'from_start',
  addedBy: null,
});

const conversation = (overrides: Partial<Conversation> = {}): Conversation => ({
  id: 'c-1',
  kind: 'group',
  name: null,
  members: [],
  memberCount: 1,
  lastMessage: null,
  unreadCount: 0,
  lastReadMessageId: null,
  createdAt: '2027-01-01T09:00:00Z',
  lastActivityAt: '2027-01-01T09:00:00Z',
  viewer: { canSend: true, canRename: true, canManageMembers: true, canLeave: true, history: 'from_start' },
  ...overrides,
});

/** The people shown on a group of `count` others, the first five of them. */
const others = (count: number) => ({
  members: ['Ada Lovelace', 'Bo Diddley', 'Cy Twombly', 'Dee Dee', 'Eve Arden', 'Fay Wray']
    .slice(0, Math.min(count, CHAT_LIMITS.previewMembers))
    .map(name => person(name)),
  memberCount: count + 1,
});

describe('chat', () => {
  it('lists every kind and role of the contract once', () => {
    // A kind or role added to the contract and not here fails to compile.
    const kinds: Record<components['schemas']['ConversationKind'], true> = { direct: true, group: true };
    const roles: Record<components['schemas']['ChatRole'], true> = { admin: true, member: true };
    expect([...CONVERSATION_KINDS].sort()).toEqual(Object.keys(kinds).sort());
    expect([...CHAT_ROLES].sort()).toEqual(Object.keys(roles).sort());
  });

  it('lists every history of the contract once', () => {
    // A history added to the contract and not here fails to compile.
    const histories: Record<components['schemas']['ChatHistory'], true> = {
      from_start: true,
      shared: true,
      since_joining: true,
    };
    expect([...CHAT_HISTORIES].sort()).toEqual(Object.keys(histories).sort());
    expect(new Set(CHAT_HISTORIES).size).toBe(CHAT_HISTORIES.length);
  });

  it('takes as many attachments on a message as on a post, as the contract states', () => {
    const schemas = JSON.parse(contract).components.schemas;
    expect(CHAT_LIMITS.attachmentsPerMessage).toBe(MEDIA_LIMITS.maxAttachments);
    expect(schemas.SendMessageRequest.properties.attachments.maxItems).toBe(CHAT_LIMITS.attachmentsPerMessage);
    expect(schemas.ConversationMessagePreview.properties.attachmentCount.maximum).toBe(
      CHAT_LIMITS.attachmentsPerMessage,
    );
  });

  it('lists every quote state of the contract once', () => {
    const states: Record<components['schemas']['QuoteState'], true> = { visible: true, deleted: true, unavailable: true };
    expect([...QUOTE_STATES].sort()).toEqual(Object.keys(states).sort());
  });

  it('cuts quotes as the contract states', () => {
    const schemas = JSON.parse(contract).components.schemas;
    expect(schemas.ConversationMessageQuote.properties.attachmentCount.maximum).toBe(
      CHAT_LIMITS.attachmentsPerMessage,
    );
    expect(CHAT_LIMITS.quoteExcerptMaxLength).toBe(CHAT_LIMITS.excerptMaxLength);
  });

  describe('messageActions', () => {
    const me = 'u-me';
    const sent = '2027-01-01T09:00:00Z';
    const hour = 60 * 60 * 1000;
    const at = (hours: number) => Date.parse(sent) + hours * hour;
    const mine = { author: { id: me }, createdAt: sent, deletedAt: null };
    const theirs = { author: { id: 'u-ada' }, createdAt: sent, deletedAt: null };
    const canSend = conversation();
    const cannotSend = conversation({ viewer: { canSend: false, canRename: false, canManageMembers: false, canLeave: false, history: 'from_start' } });

    it('lets authors edit their messages for 24 hours and delete them at any time', () => {
      expect(messageActions(mine, canSend, me, at(0))).toEqual({ canReply: true, canReact: true, canEdit: true, canDelete: true });
      expect(messageActions(mine, canSend, me, at(24) - 1).canEdit).toBe(true);
      expect(messageActions(mine, canSend, me, at(24))).toEqual({ canReply: true, canReact: true, canEdit: false, canDelete: true });
      expect(messageActions(mine, canSend, me, at(24 * 400)).canDelete).toBe(true);
    });

    it("lets nobody edit or delete someone else's message", () => {
      expect(messageActions(theirs, canSend, me, at(0))).toEqual({ canReply: true, canReact: true, canEdit: false, canDelete: false });
    });

    it('needs sending for replying, reacting and editing, but not for deleting', () => {
      expect(messageActions(mine, cannotSend, me, at(0))).toEqual({ canReply: false, canReact: false, canEdit: false, canDelete: true });
      expect(messageActions(theirs, cannotSend, me, at(0))).toEqual({ canReply: false, canReact: false, canEdit: false, canDelete: false });
    });

    it('offers nothing on a tombstone', () => {
      const deleted = { ...mine, deletedAt: '2027-01-01T09:05:00Z' };
      expect(messageActions(deleted, canSend, me, at(0))).toEqual({ canReply: false, canReact: false, canEdit: false, canDelete: false });
    });
  });

  it('counts unread up to the maximum the contract states', () => {
    const schemas = JSON.parse(contract).components.schemas;
    expect(schemas.Conversation.properties.unreadCount.maximum).toBe(CHAT_LIMITS.maxUnreadCount);
    expect(schemas.UnreadCounts.properties.chat.maximum).toBe(CHAT_LIMITS.maxUnreadCount);
  });

  describe('conversationTitle', () => {
    it('uses the name when there is one', () => {
      expect(conversationTitle(conversation({ name: 'Launch crew', ...others(3) }))).toBe('Launch crew');
    });

    it("names a one-to-one after the other person", () => {
      const direct = conversation({ kind: 'direct', members: [person('Bo Diddley')], memberCount: 2 });
      expect(conversationTitle(direct)).toBe('Bo Diddley');
    });

    it('names an unnamed group after its people', () => {
      expect(conversationTitle(conversation(others(1)))).toBe('Ada Lovelace');
      expect(conversationTitle(conversation(others(2)))).toBe('Ada Lovelace and Bo Diddley');
      expect(conversationTitle(conversation(others(3)))).toBe('Ada Lovelace, Bo Diddley and Cy Twombly');
      expect(conversationTitle(conversation(others(4)))).toBe('Ada Lovelace, Bo Diddley and 2 others');
      expect(conversationTitle(conversation(others(40)))).toBe('Ada Lovelace, Bo Diddley and 38 others');
      expect(conversationTitle(conversation(others(0)))).toBe('Only you');
    });
  });

  describe('cannotSendReason', () => {
    it('is null while the caller can send', () => {
      expect(cannotSendReason(conversation())).toBeNull();
    });

    it("says when a one-to-one's other person is deactivated", () => {
      const direct = conversation({
        kind: 'direct',
        members: [person('Bo Diddley', false)],
        memberCount: 2,
        viewer: { canSend: false, canRename: false, canManageMembers: false, canLeave: false, history: 'from_start' },
      });
      expect(cannotSendReason(direct)).toBe(
        'Bo Diddley’s account is deactivated, so they can’t receive messages.',
      );
    });

    it('falls back to a general reason', () => {
      const group = conversation({
        viewer: { canSend: false, canRename: false, canManageMembers: false, canLeave: true, history: 'from_start' },
      });
      expect(cannotSendReason(group)).toBe('You can’t send messages in this conversation.');
    });
  });
});
