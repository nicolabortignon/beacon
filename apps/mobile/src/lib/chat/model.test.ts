import { describe, expect, it } from 'vitest';
import { ada, bo, cy, directConversation, file, groupConversation, me, member, message, messageId, photo, withLastMessage } from '../../test/chatFixtures';
import {
  appendMessage,
  conversationRow,
  isNewerId,
  lastReadAtOpen,
  mergeNewest,
  messagesWithRemoval,
  messageText,
  prependOlder,
  threadMessages,
  toChatMessage,
} from './model';

const removal = { deletedAt: '2027-01-01T11:00:00Z', removedByModerator: true };

describe('conversationRow', () => {
  it('names a one-to-one after the other person, whose initials take their colour', () => {
    const row = conversationRow(withLastMessage(directConversation(), message(1, ada, { body: 'See you at 3' }), 2), me.id);
    expect(row).toStrictEqual({
      id: 'k-1',
      name: 'Ada Lovelace',
      avatarId: 'u-ada',
      members: undefined,
      memberCount: undefined,
      excerpt: 'See you at 3',
      lastMessageDeletion: undefined,
      lastActivityAt: message(1).createdAt,
      unreadCount: 2,
    });
  });

  it('names a group by its name, or its people', () => {
    expect(conversationRow(groupConversation(), me.id)).toMatchObject({ name: 'Design team', avatarId: undefined });
    expect(conversationRow(groupConversation({ name: null }), me.id).name).toBe('Ada Lovelace and Bo Diddley');
  });

  it('gives a group’s members, in the server’s order, and its size for the avatars’ "+N"', () => {
    const row = conversationRow(groupConversation({ members: [member(ada), member(bo), member(cy)], memberCount: 20 }), me.id);
    expect(row.members).toEqual([
      { id: 'u-ada', name: 'Ada Lovelace' },
      { id: 'u-bo', name: 'Bo Diddley' },
      { id: 'u-cy', name: 'Cy Twombly' },
    ]);
    // Everyone, the reader included: the row shows 2 avatars and "+17" for the other 17.
    expect(row.memberCount).toBe(20);
  });

  it('starts the excerpt with "You: " for your own message, and the author’s name in a group', () => {
    expect(conversationRow(withLastMessage(directConversation(), message(1, me, { body: 'On my way' })), me.id).excerpt).toBe('You: On my way');
    expect(conversationRow(withLastMessage(groupConversation(), message(1, bo, { body: 'Lunch?' })), me.id).excerpt).toBe('Bo Diddley: Lunch?');
    expect(conversationRow(withLastMessage(groupConversation(), message(1, me, { body: 'Yes' })), me.id).excerpt).toBe('You: Yes');
  });

  it('says what a last message of attachments only is, as the list knows only how many', () => {
    const only = (author = me, attachments = [photo('m-1')]) => message(1, author, { body: '', attachments });
    expect(conversationRow(withLastMessage(directConversation(), only()), me.id).excerpt).toBe('You: Attachment');
    expect(conversationRow(withLastMessage(directConversation(), only(ada)), me.id).excerpt).toBe('Attachment');
    expect(conversationRow(withLastMessage(groupConversation(), only(bo, [photo('m-1'), photo('m-2'), file('m-3')])), me.id).excerpt).toBe('Bo Diddley: 3 attachments');
    // Its text comes first when it has some.
    const captioned = withLastMessage(groupConversation(), message(1, bo, { body: 'The plan', attachments: [file('m-1')] }));
    expect(conversationRow(captioned, me.id).excerpt).toBe('Bo Diddley: The plan');
  });

  it('has no excerpt without a last message or its text', () => {
    expect(conversationRow(groupConversation(), me.id).excerpt).toBeNull();
    const blank = withLastMessage(groupConversation(), message(1));
    expect(conversationRow({ ...blank, lastMessage: { ...blank.lastMessage!, excerpt: null } }, me.id).excerpt).toBeNull();
  });

  it('says how a deleted last message was deleted, with no excerpt and no name before it, whoever wrote it', () => {
    const removal = { deletedAt: '2027-01-01T11:00:00Z', removedByModerator: true };
    for (const author of [me, bo]) {
      const removed = withLastMessage(groupConversation(), message(1, author, { body: '', ...removal }));
      expect(conversationRow(removed, me.id)).toMatchObject({ excerpt: null, lastMessageDeletion: removal });
    }
    // A preview that still has text (from before a fetch) shows the deletion all the same.
    const deleted = withLastMessage(directConversation(), message(1, ada, { deletedAt: removal.deletedAt }));
    expect(conversationRow(deleted, me.id)).toMatchObject({ excerpt: null, lastMessageDeletion: { deletedAt: removal.deletedAt, removedByModerator: false } });
    expect(conversationRow(withLastMessage(directConversation(), message(1)), me.id).lastMessageDeletion).toBeUndefined();
  });
});

describe('messages for the thread', () => {
  it('takes the plain text of the Markdown, and marks the reader’s own as sent', () => {
    expect(messageText('**Hi** [there](https://example.com)')).toBe('Hi there');
    expect(toChatMessage(message(1, ada, { body: '*Hello*' }), me.id)).toEqual({
      id: messageId(1),
      authorId: 'u-ada',
      authorName: 'Ada Lovelace',
      text: 'Hello',
      sentAt: message(1).createdAt,
      isOwn: false,
    });
    expect(toChatMessage(message(2, me), me.id)).toMatchObject({ isOwn: true, status: 'sent' });
  });

  it('says what a message’s attachments are', () => {
    expect(toChatMessage(message(1, ada, { body: '', attachments: [photo('m-1')] }), me.id)).toMatchObject({ text: '', attachmentSummary: 'Photo' });
    expect(toChatMessage(message(2, ada, { body: 'Both', attachments: [photo('m-1'), file('m-2')] }), me.id)).toMatchObject({
      text: 'Both',
      attachmentSummary: '2 attachments',
    });
    expect(toChatMessage(message(3), me.id)).not.toHaveProperty('attachmentSummary');
  });

  it('shows the outbox’s attachments with its message while it goes', () => {
    const [pending] = threadMessages([], [{ localId: 'local-1', body: '', attachments: [file('m-1'), file('m-2')], createdAt: '2027-01-01T11:00:00Z', status: 'sending' }], me);
    expect(pending).toMatchObject({ id: 'local-1', text: '', attachmentSummary: '2 files', status: 'sending' });
  });

  it('puts the outbox’s messages after the server’s, as the reader’s own', () => {
    const shown = threadMessages(
      [message(1)],
      [
        { localId: 'local-1', body: 'First', createdAt: '2027-01-01T11:00:00Z', status: 'failed' },
        { localId: 'local-2', body: 'Second', createdAt: '2027-01-01T11:01:00Z', status: 'sending' },
      ],
      me,
    );
    expect(shown.map((entry) => [entry.id, entry.status, entry.isOwn])).toEqual([
      [messageId(1), undefined, false],
      ['local-1', 'failed', true],
      ['local-2', 'sending', true],
    ]);
    expect(shown[1]).toMatchObject({ authorId: 'u-me', authorName: 'Mo Reader', text: 'First' });
  });

  it('converts each message once, so rows already shown keep the same object', () => {
    const first = message(1);
    const entry = { localId: 'local-1', body: 'Hi', createdAt: '2027-01-01T11:00:00Z', status: 'sending' as const };
    const before = threadMessages([first], [entry], me);
    const after = threadMessages([first, message(2)], [entry], me);
    expect(after[0]).toBe(before[0]);
    expect(after[2]).toBe(before[1]);
    // Another reader (after signing in as someone else) sees it afresh.
    expect(toChatMessage(first, 'u-other')).not.toBe(before[0]);
  });
});

describe('the thread’s messages', () => {
  it('adds a message at the end once', () => {
    const messages = [message(1)];
    expect(appendMessage(messages, message(2))).toEqual([message(1), message(2)]);
    expect(appendMessage(messages, message(1))).toBe(messages);
  });

  it('puts older pages above, skipping what’s there', () => {
    const thread = { messages: [message(3), message(4)], olderCursor: 'c3' };
    expect(prependOlder(thread, { items: [message(2), message(3)], olderCursor: 'c2' })).toEqual({
      messages: [message(2), message(3), message(4)],
      olderCursor: 'c2',
    });
  });

  it('merges a newest page that reaches what’s loaded, keeping the older messages above it', () => {
    const thread = { messages: [message(1), message(2), message(3)], olderCursor: 'c1' };
    expect(mergeNewest(thread, { items: [message(2), message(3), message(4)], olderCursor: 'c2' })).toEqual({
      messages: [message(1), message(2), message(3), message(4)],
      olderCursor: 'c1',
    });
  });

  it('replaces what’s loaded with a newest page that doesn’t reach it, so there’s no gap', () => {
    const thread = { messages: [message(1), message(2)], olderCursor: null };
    expect(mergeNewest(thread, { items: [message(8), message(9)], olderCursor: 'c8' })).toEqual({
      messages: [message(8), message(9)],
      olderCursor: 'c8',
    });
  });

  it('keeps messages that arrived live after the page, and drops those within it that are gone', () => {
    const thread = { messages: [message(1), message(2), message(3), message(5)], olderCursor: null };
    expect(mergeNewest(thread, { items: [message(1), message(3), message(4)], olderCursor: null })).toEqual({
      messages: [message(1), message(3), message(4), message(5)],
      olderCursor: null,
    });
  });

  it('empties the thread for an empty newest page', () => {
    expect(mergeNewest({ messages: [message(1)], olderCursor: null }, { items: [], olderCursor: null })).toEqual({ messages: [], olderCursor: null });
  });

  it('compares ids in time order', () => {
    expect(isNewerId(messageId(2), messageId(1))).toBe(true);
    expect(isNewerId(messageId(1), messageId(1))).toBe(false);
    expect(isNewerId(messageId(1), null)).toBe(true);
  });
});

describe('removed messages', () => {
  it('reach the thread as tombstones: how they were deleted, and no text', () => {
    const removed = message(1, ada, { body: '', ...removal });
    expect(toChatMessage(removed, me.id)).toEqual({
      id: messageId(1),
      authorId: 'u-ada',
      authorName: 'Ada Lovelace',
      text: '',
      sentAt: message(1).createdAt,
      isOwn: false,
      deletedAt: removal.deletedAt,
      removedByModerator: true,
    });
    const deleted = message(2, me, { body: '', deletedAt: removal.deletedAt });
    expect(toChatMessage(deleted, me.id)).toMatchObject({ isOwn: true, text: '', deletedAt: removal.deletedAt, removedByModerator: false });
  });

  it('become tombstones in their place, their author and time kept', () => {
    const messages = [message(1), message(2), message(3)];
    const removed = messagesWithRemoval(messages, messageId(2), removal);
    expect(removed.map((shown) => shown.id)).toEqual([messageId(1), messageId(2), messageId(3)]);
    expect(removed[1]).toEqual({ ...message(2), body: '', ...removal });
    expect(removed[0]).toBe(messages[0]);
    expect(removed[2]).toBe(messages[2]);
  });

  it('take their attachments with them', () => {
    const withPhoto = message(2, ada, { body: 'Look', attachments: [photo('m-1')] });
    const [removed] = messagesWithRemoval([withPhoto], withPhoto.id, removal);
    expect(removed).toEqual({ ...withPhoto, body: '', attachments: [], ...removal });
    expect(toChatMessage(removed!, me.id)).not.toHaveProperty('attachmentSummary');
    // Even if a tombstone somehow still listed them.
    expect(toChatMessage({ ...withPhoto, ...removal }, me.id)).not.toHaveProperty('attachmentSummary');
  });

  it('leave the list as it is when the message isn’t there, or was deleted already', () => {
    const messages = [message(1), message(2)];
    expect(messagesWithRemoval(messages, messageId(9), removal)).toBe(messages);
    const removed = messagesWithRemoval(messages, messageId(2), removal);
    expect(messagesWithRemoval(removed, messageId(2), { ...removal, deletedAt: '2027-01-01T12:00:00Z' })).toBe(removed);
  });
});

describe('lastReadAtOpen', () => {
  it('is the last read message only when something was unread', () => {
    expect(lastReadAtOpen({ unreadCount: 3, lastReadMessageId: messageId(4) })).toBe(messageId(4));
    expect(lastReadAtOpen({ unreadCount: 0, lastReadMessageId: messageId(4) })).toBeUndefined();
    expect(lastReadAtOpen({ unreadCount: 3, lastReadMessageId: null })).toBeUndefined();
  });
});
