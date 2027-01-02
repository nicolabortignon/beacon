import { describe, expect, it } from 'vitest';
import type { components } from '@beacon/api';
import contract from '../../../contracts/openapi.json?raw';
import {
  CHAT_HISTORIES,
  CHAT_LIMITS,
  CHAT_ROLES,
  CONVERSATION_KINDS,
  QUOTE_STATES,
  addedPeopleMessage,
  cannotSendReason,
  conversationTitle,
  memberHistoryLine,
  messageActions,
  peopleAdded,
  receiptWords,
  threadStartNote,
  type ChatHistory,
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
  receipt: null,
  mentioned: false,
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

  it('watches as many people as the contract takes in presence.watch', () => {
    const schemas = JSON.parse(contract).components.schemas;
    expect(schemas.PresenceWatchData.properties.userIds.maxItems).toBe(CHAT_LIMITS.presenceWatchMax);
  });

  it('shows typing for two missed signals', () => {
    expect(CHAT_LIMITS.typingTimeoutMs).toBe(2 * CHAT_LIMITS.typingSignalMs);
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

  describe('memberHistoryLine', () => {
    const ada = person('Ada Lovelace').user;
    const added = (history: ChatHistory, addedBy: ConversationMember['addedBy']) => ({
      ...person('Bo Diddley'),
      history,
      addedBy,
    });

    it('says nothing for people there from the start', () => {
      expect(memberHistoryLine(added('from_start', null), 'u-Me')).toBeNull();
      // Even were an adder recorded: there's no choice to show.
      expect(memberHistoryLine(added('from_start', ada), 'u-Me')).toBeNull();
    });

    it('says who added someone, and what they chose', () => {
      expect(memberHistoryLine(added('shared', ada), 'u-Me')).toBe(
        'Added by Ada Lovelace · Chat history shared',
      );
      expect(memberHistoryLine(added('since_joining', ada), 'u-Me')).toBe(
        'Added by Ada Lovelace · New messages only',
      );
    });

    it('says "you" to the reader who added them', () => {
      expect(memberHistoryLine(added('shared', ada), ada.id)).toBe('Added by you · Chat history shared');
      expect(memberHistoryLine(added('since_joining', ada), ada.id)).toBe(
        'Added by you · New messages only',
      );
    });

    it('shows the choice alone when who added them isn’t known', () => {
      expect(memberHistoryLine(added('shared', null), 'u-Me')).toBe('Chat history shared');
      expect(memberHistoryLine(added('since_joining', null), 'u-Me')).toBe('New messages only');
    });

    it('reads a history it doesn’t know as there from the start', () => {
      const later = added('from_the_future' as ChatHistory, ada);
      expect(memberHistoryLine(later, 'u-Me')).toBeNull();
    });
  });

  describe('threadStartNote', () => {
    const viewer = conversation().viewer;
    const withHistory = (history: ChatHistory) => ({ viewer: { ...viewer, history } });

    it('says where the thread starts for someone added with only new messages', () => {
      expect(threadStartNote(withHistory('since_joining'))).toBe(
        'You can read messages sent since you joined',
      );
    });

    it('says nothing to anyone who can read it all, or was given its history', () => {
      expect(threadStartNote(withHistory('from_start'))).toBeNull();
      expect(threadStartNote(withHistory('shared'))).toBeNull();
      expect(threadStartNote(withHistory('from_the_future' as ChatHistory))).toBeNull();
    });
  });

  describe('peopleAdded', () => {
    const me = person('Me').user;
    const priya = person('Priya').user;
    const member = (name: string, fields: Partial<ConversationMember> = {}) => ({
      ...person(name),
      ...fields,
    });
    const everyone = [
      member('Me', { role: 'admin' }),
      member('Ada', { history: 'since_joining', addedBy: me }),
      member('Bo', { history: 'shared', addedBy: me }),
      member('Cy', { history: 'since_joining', addedBy: priya }),
      member('Di'),
    ];
    const names = (members: ConversationMember[]) => members.map((m) => m.user.displayName);

    it('is the people asked for whom the answer lists as added by the adder, as asked', () => {
      const asked = ['u-Ada', 'u-Bo', 'u-Cy', 'u-Di'];
      expect(names(peopleAdded(everyone, { userIds: asked }, { adderId: me.id }))).toEqual(['Ada']);
      expect(
        names(peopleAdded(everyone, { userIds: asked, shareHistory: true }, { adderId: me.id })),
      ).toEqual(['Bo']);
    });

    it('leaves out people known to be in it already, whoever added them', () => {
      const added = peopleAdded(
        everyone,
        { userIds: ['u-Ada', 'u-Cy'], shareHistory: false },
        { adderId: me.id, knownIn: ['u-Me', 'u-Ada'] },
      );
      expect(added).toEqual([]);
    });

    it('never counts people who weren’t asked for', () => {
      expect(peopleAdded(everyone, { userIds: ['u-Di'] }, { adderId: me.id })).toEqual([]);
    });
  });

  describe('receiptWords', () => {
    const words = (seenCount: number, audienceCount: number, kind: 'direct' | 'group') =>
      receiptWords({ seenCount, audienceCount }, kind);

    it('says Seen in a one-to-one once the other person has read it', () => {
      expect(words(1, 1, 'direct')).toBe('Seen');
      expect(words(0, 1, 'direct')).toBe('Sent');
    });

    it('says who has seen it in a group, and when everyone has', () => {
      expect(words(0, 4, 'group')).toBe('Sent');
      expect(words(1, 4, 'group')).toBe('Seen by 1');
      expect(words(3, 4, 'group')).toBe('Seen by 3');
      expect(words(4, 4, 'group')).toBe('Seen by everyone');
    });

    it('says Sent when it counts among nobody', () => {
      // Everyone else left, was deactivated, or joined after it.
      expect(words(0, 0, 'group')).toBe('Sent');
      expect(words(0, 0, 'direct')).toBe('Sent');
    });

    it('counts at most the people a group can hold, as the contract states', () => {
      const schemas = JSON.parse(contract).components.schemas;
      expect(schemas.MessageReceipt.properties.audienceCount.maximum).toBe(CHAT_LIMITS.maxMembers - 1);
      expect(schemas.MessageReceipt.properties.seenCount.maximum).toBe(CHAT_LIMITS.maxMembers - 1);
      expect(schemas.ConversationSeenBy.properties.items.maxItems).toBe(CHAT_LIMITS.maxMembers - 1);
      expect(words(249, 249, 'group')).toBe('Seen by everyone');
    });
  });

  describe('addedPeopleMessage', () => {
    const say = (userIds: string[], shareHistory: boolean | undefined, added: number) =>
      addedPeopleMessage('Launch crew', { userIds, shareHistory }, added);

    it('says how many people were added', () => {
      expect(say(['a'], undefined, 1)).toBe('Added 1 person to Launch crew.');
      expect(say(['a', 'b', 'c'], false, 3)).toBe('Added 3 people to Launch crew.');
    });

    it('says they can read the chat’s history when it was shared', () => {
      expect(say(['a', 'b'], true, 2)).toBe(
        'Added 2 people to Launch crew. They can read the chat’s history.',
      );
    });

    it('says how many were in it already', () => {
      expect(say(['a', 'b', 'c'], true, 1)).toBe(
        'Added 1 person to Launch crew. They can read the chat’s history. 2 were already in it.',
      );
      expect(say(['a', 'b'], false, 1)).toBe('Added 1 person to Launch crew. 1 was already in it.');
    });

    it('says when everyone chosen was in it already', () => {
      expect(say(['a', 'b'], true, 0)).toBe('Everyone you chose was already in Launch crew.');
    });
  });
});
