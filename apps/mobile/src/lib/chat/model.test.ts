import type { ConversationMessageQuote, UserSummary } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { ada, bo, cy, directConversation, file, groupConversation, me, member, message, messageId, photo, withLastMessage } from '../../test/chatFixtures';
import { createApiClient } from '../api';
import { createPhotoSource } from '../media/urls';
import {
  appendMessage,
  conversationAvatar,
  conversationMenuItems,
  conversationRow,
  emptyThreadText,
  headerTitleMaxWidth,
  isNewerId,
  lastReadAtOpen,
  memberDescription,
  mergeNewest,
  chatQuote,
  chatReactions,
  locallyChanged,
  messagesWithEdit,
  messagesWithHeardEdit,
  messagesWithMessage,
  messagesWithOwnReaction,
  messagesWithReactions,
  messagesWithRemoval,
  messageText,
  prependOlder,
  threadMessages,
  toChatMessage,
} from './model';

const removal = { deletedAt: '2027-01-01T11:00:00Z', removedByModerator: true };

// Profile photos, as the app loads them from a 3× phone.
const api = createApiClient({ baseUrl: 'https://beacon.example.com', token: 'tok_123' });
const photoSource = createPhotoSource(api, 3);
// A photo's media ID for each person: the server's photo paths are UUIDs.
const mediaOf = (person: UserSummary) => `0190a3c4-5e6f-7a8b-9c0d-${person.id.replace(/[^a-f]/g, '').padEnd(12, '0')}`;
const withPhoto = (person: UserSummary): UserSummary => ({ ...person, photo: { thumb: `/api/v1/media/${mediaOf(person)}/thumb`, large: `/api/v1/media/${mediaOf(person)}/large` } });
const thumbOf = (person: UserSummary) => ({ uri: `https://beacon.example.com/api/v1/media/${mediaOf(person)}/thumb`, headers: { Authorization: 'Bearer tok_123' } });

describe('conversationAvatar', () => {
  it('is a one-to-one’s other person, or a group’s listed members and its size', () => {
    expect(conversationAvatar(directConversation({ members: [member(withPhoto(ada))] }), photoSource)).toStrictEqual({
      avatarId: 'u-ada',
      avatarPhoto: thumbOf(ada),
      members: undefined,
      memberCount: undefined,
    });
    expect(conversationAvatar(groupConversation({ members: [member(withPhoto(ada)), member(bo), member(cy)], memberCount: 20 }), photoSource)).toStrictEqual({
      avatarId: undefined,
      avatarPhoto: undefined,
      members: [
        { id: 'u-ada', name: 'Ada Lovelace', photo: thumbOf(ada) },
        { id: 'u-bo', name: 'Bo Diddley', photo: null },
        { id: 'u-cy', name: 'Cy Twombly', photo: null },
      ],
      memberCount: 20,
    });
  });

  it('is what the list row shows, so the thread’s header matches it', () => {
    for (const conversation of [directConversation({ members: [member(withPhoto(ada))] }), groupConversation({ members: [member(withPhoto(ada)), member(bo)] })]) {
      expect(conversationRow(conversation, me.id, photoSource)).toMatchObject(conversationAvatar(conversation, photoSource));
    }
  });
});

describe('headerTitleMaxWidth', () => {
  it('leaves room for the back button and More actions on both sides, as iOS centres the title', () => {
    expect(headerTitleMaxWidth(390, 44, 16)).toBe(270);
    expect(headerTitleMaxWidth(320, 44, 16)).toBe(200);
    expect(headerTitleMaxWidth(100, 44, 16)).toBe(0);
  });
});

describe('conversationRow', () => {
  it('names a one-to-one after the other person, whose initials take their colour', () => {
    const row = conversationRow(withLastMessage(directConversation(), message(1, ada, { body: 'See you at 3' }), 2), me.id);
    expect(row).toStrictEqual({
      id: 'k-1',
      name: 'Ada Lovelace',
      avatarId: 'u-ada',
      avatarPhoto: null,
      members: undefined,
      memberCount: undefined,
      excerpt: 'See you at 3',
      lastMessageDeletion: undefined,
      lastActivityAt: message(1).createdAt,
      unreadCount: 2,
    });
  });

  it('names a group by its name, or its people', () => {
    expect(conversationRow(groupConversation(), me.id)).toMatchObject({ name: 'Design team', avatarId: undefined, avatarPhoto: undefined });
    expect(conversationRow(groupConversation({ name: null }), me.id).name).toBe('Ada Lovelace and Bo Diddley');
  });

  it('gives a group’s members, in the server’s order, and its size for the avatars’ "+N"', () => {
    const row = conversationRow(groupConversation({ members: [member(ada), member(bo), member(cy)], memberCount: 20 }), me.id);
    expect(row.members).toEqual([
      { id: 'u-ada', name: 'Ada Lovelace', photo: null },
      { id: 'u-bo', name: 'Bo Diddley', photo: null },
      { id: 'u-cy', name: 'Cy Twombly', photo: null },
    ]);
    // Everyone, the reader included: the row shows 3 avatars and "+16" for the other 16.
    expect(row.memberCount).toBe(20);
  });

  it('shows the other person’s photo in a one-to-one, and the members’ in a group', () => {
    expect(conversationRow(directConversation({ members: [member(withPhoto(ada))] }), me.id, photoSource).avatarPhoto).toEqual(thumbOf(ada));
    const group = conversationRow(groupConversation({ members: [member(withPhoto(ada)), member(bo)] }), me.id, photoSource);
    expect(group.avatarPhoto).toBeUndefined();
    expect(group.members).toEqual([
      { id: 'u-ada', name: 'Ada Lovelace', photo: thumbOf(ada) },
      { id: 'u-bo', name: 'Bo Diddley', photo: null },
    ]);
  });

  it('shows initials without a way to load photos', () => {
    expect(conversationRow(directConversation({ members: [member(withPhoto(ada))] }), me.id).avatarPhoto).toBeNull();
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

// Profile photos, as the app loads them from a 3× phone.
const api = createApiClient({ baseUrl: 'https://beacon.example.com', token: 'tok_123' });
const photoSource = createPhotoSource(api, 3);
// A photo's media ID for each person: the server's photo paths are UUIDs.
const mediaOf = (person: UserSummary) => `0190a3c4-5e6f-7a8b-9c0d-${person.id.replace(/[^a-f]/g, '').padEnd(12, '0')}`;
const withPhoto = (person: UserSummary): UserSummary => ({ ...person, photo: { thumb: `/api/v1/media/${mediaOf(person)}/thumb`, large: `/api/v1/media/${mediaOf(person)}/large` } });
const thumbOf = (person: UserSummary) => ({ uri: `https://beacon.example.com/api/v1/media/${mediaOf(person)}/thumb`, headers: { Authorization: 'Bearer tok_123' } });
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

  it('gives someone else’s message their photo, for the avatar beside it; the reader’s own have none', () => {
    expect(toChatMessage(message(1, withPhoto(ada)), me.id, photoSource).authorPhoto).toEqual(thumbOf(ada));
    expect(toChatMessage(message(2, ada), me.id, photoSource)).not.toHaveProperty('authorPhoto');
    expect(toChatMessage(message(3, withPhoto(me)), me.id, photoSource)).not.toHaveProperty('authorPhoto');
    const shown = threadMessages([message(4, withPhoto(bo))], [], me, photoSource);
    expect(shown[0]?.authorPhoto).toEqual(thumbOf(bo));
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
    // A new session, whose photos go with its own token, sees it afresh, then keeps it.
    const session = createPhotoSource(api, 3);
    const withPhotos = toChatMessage(first, me.id, session);
    expect(withPhotos).not.toBe(before[0]);
    expect(toChatMessage(first, me.id, session)).toBe(withPhotos);
    // So does another reader (after signing in as someone else).
    expect(toChatMessage(first, 'u-other', session)).not.toBe(withPhotos);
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

const summary = (counts: Partial<Record<'like' | 'love' | 'celebrate' | 'thanks' | 'insightful' | 'funny' | 'sad', number>>, viewerReaction: 'like' | 'love' | null = null) => {
  const all = { like: 0, love: 0, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0, ...counts };
  return { counts: all, total: Object.values(all).reduce((sum, count) => sum + count, 0), viewerReaction };
};
const visibleQuote = (n: number, excerpt: string | null = `Message ${n}`, attachmentCount = 0): ConversationMessageQuote => ({
  state: 'visible',
  id: messageId(n),
  author: ada,
  excerpt,
  attachmentCount,
});

describe('replies, reactions and edits for the thread', () => {
  it('shows a reply’s quote in its three states, counting the quoted message’s attachments', () => {
    expect(chatQuote(visibleQuote(1, 'Lunch?'))).toEqual({ state: 'visible', targetId: messageId(1), authorName: 'Ada Lovelace', text: 'Lunch?' });
    expect(chatQuote(visibleQuote(1, null, 2))).toEqual({ state: 'visible', targetId: messageId(1), authorName: 'Ada Lovelace', attachmentSummary: '2 attachments' });
    expect(chatQuote(visibleQuote(1, 'Look', 1))).toEqual({ state: 'visible', targetId: messageId(1), authorName: 'Ada Lovelace', text: 'Look', attachmentSummary: 'Attachment' });
    expect(chatQuote({ state: 'deleted', id: messageId(1), author: ada, excerpt: null, attachmentCount: 0 })).toEqual({ state: 'deleted', targetId: messageId(1), authorName: 'Ada Lovelace' });
    expect(chatQuote({ state: 'unavailable', id: null, author: null, excerpt: null, attachmentCount: 0 })).toEqual({ state: 'unavailable' });
  });

  it('shows the reactions people used as chips, in the seven’s order, the reader’s own on', () => {
    expect(chatReactions(summary({ love: 1, like: 3 }, 'like'))).toEqual([
      { type: 'like', emoji: '👍', label: 'Like', count: 3, isMine: true },
      { type: 'love', emoji: '❤️', label: 'Love', count: 1, isMine: false },
    ]);
    expect(chatReactions(summary({}))).toEqual([]);
    // The reader's own before the counts have caught up: it still shows, as one.
    expect(chatReactions(summary({}, 'love'))).toEqual([{ type: 'love', emoji: '❤️', label: 'Love', count: 1, isMine: true }]);
  });

  it('gives the thread a message’s quote, reactions and edit', () => {
    const reply = message(2, ada, { replyTo: visibleQuote(1), reactions: summary({ like: 2 }, 'like'), editedAt: '2027-01-01T10:09:00Z' });
    expect(toChatMessage(reply, me.id)).toMatchObject({
      editedAt: '2027-01-01T10:09:00Z',
      quote: { state: 'visible', targetId: messageId(1), authorName: 'Ada Lovelace', text: 'Message 1' },
      reactions: [{ type: 'like', count: 2, isMine: true }],
    });
    // None of them on a plain message, nor on a tombstone.
    expect(toChatMessage(message(3), me.id)).not.toHaveProperty('quote');
    expect(toChatMessage(message(3), me.id)).not.toHaveProperty('reactions');
    expect(toChatMessage(message(3), me.id)).not.toHaveProperty('editedAt');
    const gone = toChatMessage({ ...reply, body: '', deletedAt: removal.deletedAt }, me.id);
    expect(gone).not.toHaveProperty('quote');
    expect(gone).not.toHaveProperty('reactions');
  });

  it('shows the quote of a reply on its way', () => {
    const entry = { localId: 'local-1', body: 'Yes', createdAt: '2027-01-01T12:00:00Z', status: 'sending' as const, replyTo: { quote: visibleQuote(1, 'Lunch?') } };
    const [pending] = threadMessages([], [entry], me);
    expect(pending?.quote).toEqual({ state: 'visible', targetId: messageId(1), authorName: 'Ada Lovelace', text: 'Lunch?' });
  });
});

describe('edited messages', () => {
  const edit = { messageId: messageId(1), body: 'Lunch at **two**?', excerpt: 'Lunch at two?', editedAt: '2027-01-01T10:20:00Z' };

  it('take the new body and say when, and quotes of them show the new text', () => {
    const messages = [message(1), message(2, bo, { replyTo: visibleQuote(1) }), message(3, cy, { replyTo: visibleQuote(9) })];
    const edited = messagesWithEdit(messages, edit);
    expect(edited[0]).toEqual({ ...message(1), body: 'Lunch at **two**?', editedAt: '2027-01-01T10:20:00Z' });
    expect(edited[1]?.replyTo).toEqual({ ...visibleQuote(1), excerpt: 'Lunch at two?' });
    expect(edited[2]).toBe(messages[2]);
  });

  it('update quotes of a message that isn’t loaded, and leave deleted ones and the list alone', () => {
    const quoting = [message(5, bo, { replyTo: visibleQuote(1) })];
    expect(messagesWithEdit(quoting, edit)[0]?.replyTo?.excerpt).toBe('Lunch at two?');
    const gone = [message(1, ada, { body: '', deletedAt: removal.deletedAt })];
    expect(messagesWithEdit(gone, edit)).toBe(gone);
    const untouched = [message(7)];
    expect(messagesWithEdit(untouched, edit)).toBe(untouched);
  });

  it('take the server’s copy in their place', () => {
    const messages = [message(1), message(2)];
    const answer = message(2, ada, { body: 'Fixed', editedAt: '2027-01-01T10:30:00Z' });
    expect(messagesWithMessage(messages, answer)).toEqual([message(1), answer]);
    expect(messagesWithMessage(messages, message(9))).toBe(messages);
  });

  it('take an edit heard before a page again, unless the page has it or a later one', () => {
    // A page made before the edit: the message and quotes of it take it again.
    const before = [message(1), message(2, bo, { replyTo: visibleQuote(1) })];
    const again = messagesWithHeardEdit(before, edit);
    expect(again[0]).toMatchObject({ body: 'Lunch at **two**?', editedAt: '2027-01-01T10:20:00Z' });
    expect(again[1]?.replyTo?.excerpt).toBe('Lunch at two?');
    const earlierEdit = [message(1, ada, { body: 'Lunch at one?', editedAt: '2027-01-01T10:10:00Z' })];
    expect(messagesWithHeardEdit(earlierEdit, edit)[0]).toMatchObject({ body: 'Lunch at **two**?' });
    // A page that has it, or a later edit it wasn't told of: left as it is.
    const same = [message(1, ada, { body: 'Lunch at **two**?', editedAt: '2027-01-01T10:20:00Z' })];
    expect(messagesWithHeardEdit(same, edit)).toBe(same);
    const later = [message(1, ada, { body: 'Lunch at three?', editedAt: '2027-01-01T10:30:00.5Z' }), message(2, bo, { replyTo: visibleQuote(1, 'Lunch at three?') })];
    expect(messagesWithHeardEdit(later, edit)).toBe(later);
    // Not loaded: quotes of it take it.
    const quoting = [message(5, bo, { replyTo: visibleQuote(1) })];
    expect(messagesWithHeardEdit(quoting, edit)[0]?.replyTo?.excerpt).toBe('Lunch at two?');
  });

  it('keep a tombstone when an edit’s answer comes after the deletion', () => {
    const answer = message(2, ada, { body: 'Fixed', editedAt: '2027-01-01T10:30:00Z' });
    const deleted = [message(1), message(2, ada, { body: '', deletedAt: removal.deletedAt })];
    expect(messagesWithMessage(deleted, answer)).toBe(deleted);
    const removed = [message(2, ada, { body: '', deletedAt: null, removedByModerator: true })];
    expect(messagesWithMessage(removed, answer)).toBe(removed);
  });
});

describe('deleted messages and their quotes', () => {
  it('lose their quote and reactions, and replies quoting them say they were deleted', () => {
    const messages = [message(1, ada, { replyTo: visibleQuote(0), reactions: summary({ like: 2 }, 'like') }), message(2, bo, { replyTo: visibleQuote(1, 'Hi', 1) })];
    const removed = messagesWithRemoval(messages, messageId(1), { deletedAt: removal.deletedAt, removedByModerator: false });
    expect(removed[0]).toMatchObject({ body: '', replyTo: null, reactions: summary({}), deletedAt: removal.deletedAt, removedByModerator: false });
    expect(removed[1]?.replyTo).toEqual({ state: 'deleted', id: messageId(1), author: ada, excerpt: null, attachmentCount: 0 });
  });

  it('update quotes even when the deleted message isn’t loaded', () => {
    const messages = [message(5, bo, { replyTo: visibleQuote(1) })];
    expect(messagesWithRemoval(messages, messageId(1), removal)[0]?.replyTo?.state).toBe('deleted');
  });
});

describe('reactions arriving', () => {
  it('take the counts from everyone, keeping the reader’s own reaction', () => {
    const messages = [message(1, ada, { reactions: summary({ like: 1 }, 'like') }), message(2)];
    const next = messagesWithReactions(messages, messageId(1), summary({ like: 1, love: 2 }).counts, 3);
    expect(next[0]?.reactions).toEqual(summary({ like: 1, love: 2 }, 'like'));
    expect(next[1]).toBe(messages[1]);
    expect(messagesWithReactions(messages, messageId(9), summary({}).counts, 0)).toBe(messages);
  });

  it('take the reader’s own reaction from another device, leaving the counts', () => {
    const messages = [message(1, ada, { reactions: summary({ love: 1 }, null) })];
    expect(messagesWithOwnReaction(messages, messageId(1), 'love')[0]?.reactions).toEqual(summary({ love: 1 }, 'love'));
    expect(messagesWithOwnReaction(messages, messageId(1), null)).toBe(messages);
  });

  it('leave a tombstone alone', () => {
    const messages = [message(1, ada, { body: '', deletedAt: removal.deletedAt })];
    expect(messagesWithReactions(messages, messageId(1), summary({ like: 1 }).counts, 1)).toBe(messages);
    expect(messagesWithOwnReaction(messages, messageId(1), 'like')).toBe(messages);
  });
});

describe('locallyChanged', () => {
  it('shows a message being deleted as a tombstone, and the reader’s reaction as chosen, until the server answers', () => {
    const messages = [message(1, me, { reactions: summary({ like: 2 }, 'like') }), message(2, ada, { reactions: summary({ like: 2 }, 'like') })];
    const shown = locallyChanged(messages, { deleting: new Map([[messageId(1), removal.deletedAt]]), reactions: new Map([[messageId(2), 'love' as const]]) });
    expect(shown[0]).toMatchObject({ body: '', deletedAt: removal.deletedAt, removedByModerator: false, reactions: summary({}) });
    expect(shown[1]?.reactions).toEqual(summary({ like: 1, love: 1 }, 'love'));
  });

  it('is the same list while nothing is on its way', () => {
    const messages = [message(1)];
    expect(locallyChanged(messages, { deleting: new Map(), reactions: new Map() })).toBe(messages);
    // A reaction that's already the server's changes nothing.
    const reacted = [message(1, ada, { reactions: summary({ like: 1 }, 'like') })];
    expect(locallyChanged(reacted, { deleting: new Map(), reactions: new Map([[messageId(1), 'like' as const]]) })[0]).toBe(reacted[0]);
  });
});

describe('conversationMenuItems', () => {
  const admin = { ...groupConversation().viewer, canManageMembers: true };

  it('offers a group’s admins Add people, after People', () => {
    expect(conversationMenuItems(groupConversation({ viewer: admin }), false)).toEqual(['people', 'add-people', 'leave']);
  });

  it('doesn’t offer it to members who aren’t admins', () => {
    expect(conversationMenuItems(groupConversation(), false)).toEqual(['people', 'leave']);
  });

  it('doesn’t offer it, or leaving, once the reader is no longer in it', () => {
    expect(conversationMenuItems(groupConversation({ viewer: admin }), true)).toEqual(['people']);
  });

  it('offers the other person’s profile in a one-to-one, and never Add people', () => {
    expect(conversationMenuItems(directConversation({ viewer: { ...directConversation().viewer, canManageMembers: true } }), false)).toEqual(['profile']);
  });
});

describe('memberDescription', () => {
  it('says who added someone and what they chose, after the job', () => {
    expect(memberDescription(member(ada, { history: 'shared', addedBy: bo }), me.id)).toBe('Engineer · R&D · Added by Bo Diddley · Chat history shared');
    expect(memberDescription(member(bo, { history: 'since_joining', addedBy: me }), me.id)).toBe('Added by you · New messages only');
  });

  it('says only the choice when who added them isn’t known', () => {
    expect(memberDescription(member(bo, { history: 'since_joining', addedBy: null }), me.id)).toBe('New messages only');
  });

  it('is the job alone, or nothing, for people there from the start', () => {
    expect(memberDescription(member(ada), me.id)).toBe('Engineer · R&D');
    expect(memberDescription(member(bo), me.id)).toBeNull();
    expect(memberDescription(member(bo, { history: 'shared', addedBy: ada }), null)).toBe('Added by Ada Lovelace · Chat history shared');
  });
});

describe('emptyThreadText', () => {
  it('asks for the first message', () => {
    expect(emptyThreadText(groupConversation())).toEqual({ title: 'No messages yet', description: 'Write the first one below.' });
  });

  it('tells someone added with only new messages what they can read', () => {
    const joined = groupConversation({ viewer: { ...groupConversation().viewer, history: 'since_joining' } });
    expect(emptyThreadText(joined)).toEqual({
      title: 'No messages yet',
      description: 'You can read messages sent since you joined. Write one below.',
    });
  });
});
