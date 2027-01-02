import type {Conversation} from '@beacon/core';
import {QueryClient} from '@tanstack/react-query';
import {describe, expect, it} from 'vitest';
import {
  chatKeys,
  type ConversationsData,
  listedConversations,
  type MessagesData,
  messagesInOrder
} from '../lib/chat';
import {
  conversationId,
  conversationsPageFixture,
  directFixture,
  groupChatFixture,
  messageFixture,
  messageId,
  messagesPageFixture,
  messageTime
} from '../test/chatFixtures';
import {member, owner, summaryOf} from '../test/fixtures';
import type {OutboxEntry} from './outbox';
import {
  applyRemoval,
  mayBeUnread,
  messageArrived,
  type MessageRemoval,
  messagesWithRemoval,
  withRemovedPreview
} from './chatCache';

const direct = conversationId(1);
const group = conversationId(2);
const removal: MessageRemoval = {deletedAt: messageTime(30), removedByModerator: true};

/** Two pages of messages in the one-to-one: 3 and 4 newest, then 1 and 2. */
function twoPages(): MessagesData {
  return {
    pages: [
      messagesPageFixture([messageFixture(3), messageFixture(4)], messageId(3)),
      messagesPageFixture([messageFixture(1), messageFixture(2)])
    ],
    pageParams: [null, messageId(3)]
  };
}

/** A query client with the list (the one-to-one's last message is 4, unread), and its messages. */
function cached() {
  const queryClient = new QueryClient();
  const last = {
    id: messageId(4),
    author: messageFixture(4).author,
    excerpt: 'Message number 4',
    attachmentCount: 0,
    createdAt: messageTime(4),
    deletedAt: null,
    removedByModerator: false
  };
  const conversation = directFixture(1, {
    lastMessage: last,
    lastActivityAt: messageTime(4),
    unreadCount: 2
  });
  queryClient.setQueryData<ConversationsData>(chatKeys.list(), {
    pages: [conversationsPageFixture([conversation, groupChatFixture()])],
    pageParams: [null]
  });
  queryClient.setQueryData<Conversation>(chatKeys.conversation(direct), conversation);
  queryClient.setQueryData<MessagesData>(chatKeys.messages(direct), twoPages());
  return queryClient;
}

const messages = (queryClient: QueryClient) =>
  messagesInOrder(queryClient.getQueryData<MessagesData>(chatKeys.messages(direct)));
const listed = (queryClient: QueryClient) =>
  listedConversations(queryClient.getQueryData<ConversationsData>(chatKeys.list()));

describe('messagesWithRemoval', () => {
  it('makes the message a tombstone in its place, in whichever page has it', () => {
    const data = messagesWithRemoval(twoPages(), messageId(2), removal);

    expect(messagesInOrder(data).map(message => message.body)).toEqual([
      'Message number 1',
      '',
      'Message number 3',
      'Message number 4'
    ]);
    expect(messagesInOrder(data)[1]).toEqual({
      ...messageFixture(2),
      body: '',
      deletedAt: messageTime(30),
      removedByModerator: true
    });
  });

  it('keeps the pages it doesn’t change', () => {
    const before = twoPages();
    const after = messagesWithRemoval(before, messageId(2), removal);

    expect(after.pages[0]).toBe(before.pages[0]);
    expect(after.pageParams).toBe(before.pageParams);
  });

  it('gives the same data back when the message isn’t there or is deleted already', () => {
    const data = twoPages();
    expect(messagesWithRemoval(data, messageId(9), removal)).toBe(data);

    const removed = messagesWithRemoval(data, messageId(3), removal);
    const again = {...removal, deletedAt: messageTime(40)};
    expect(messagesWithRemoval(removed, messageId(3), again)).toBe(removed);
  });
});

describe('withRemovedPreview', () => {
  it('shows the preview as removed when the last message is the one removed', () => {
    expect(withRemovedPreview(directFixture(), messageId(1), removal).lastMessage).toEqual({
      ...directFixture().lastMessage,
      excerpt: null,
      deletedAt: messageTime(30),
      removedByModerator: true
    });
  });

  it('leaves the conversation as it is for any other message, or when it says so already', () => {
    const conversation = directFixture();
    expect(withRemovedPreview(conversation, messageId(9), removal)).toBe(conversation);
    const empty = directFixture(1, {lastMessage: null});
    expect(withRemovedPreview(empty, messageId(1), removal)).toBe(empty);
    const removed = withRemovedPreview(conversation, messageId(1), removal);
    expect(withRemovedPreview(removed, messageId(1), removal)).toBe(removed);
  });
});

describe('mayBeUnread', () => {
  it('is someone else’s message after the last read one while something is unread', () => {
    // The one-to-one: 4 is the last message, 2 unread, read up to 1.
    expect(mayBeUnread(cached(), direct, messageId(4), owner.id)).toBe(true);
    expect(mayBeUnread(cached(), direct, messageId(3), owner.id)).toBe(true);
  });

  it('isn’t a message read already, or in a conversation with nothing unread', () => {
    expect(mayBeUnread(cached(), direct, messageId(1), owner.id)).toBe(false);
    // The group: nothing unread.
    expect(mayBeUnread(cached(), group, messageId(5), owner.id)).toBe(false);
  });

  it('isn’t the reader’s own, when the messages or the preview say who wrote it', () => {
    const queryClient = cached();
    expect(mayBeUnread(queryClient, direct, messageId(4), member.id)).toBe(false);
    queryClient.removeQueries({queryKey: chatKeys.messages(direct)});
    expect(mayBeUnread(queryClient, direct, messageId(4), member.id)).toBe(false);
    // Who wrote 3 isn't known any more: it may be unread.
    expect(mayBeUnread(queryClient, direct, messageId(3), member.id)).toBe(true);
  });

  it('asks the open conversation when the list doesn’t have it, and is undefined without either', () => {
    const queryClient = cached();
    queryClient.removeQueries({queryKey: chatKeys.list()});
    expect(mayBeUnread(queryClient, direct, messageId(4), owner.id)).toBe(true);
    queryClient.removeQueries({queryKey: chatKeys.conversation(direct)});
    expect(mayBeUnread(queryClient, direct, messageId(4), owner.id)).toBeUndefined();
  });

  it('counts everything as after the last read one when nothing was read', () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData<Conversation>(
      chatKeys.conversation(direct),
      directFixture(1, {unreadCount: 1, lastReadMessageId: null, lastMessage: null})
    );
    expect(mayBeUnread(queryClient, direct, messageId(1), owner.id)).toBe(true);
  });
});

describe('applyRemoval', () => {
  it('puts a tombstone in the cached messages and shows the list’s preview of it as removed', () => {
    const queryClient = cached();

    applyRemoval(queryClient, direct, messageId(4), removal);

    expect(messages(queryClient).map(message => message.id)).toEqual(
      [1, 2, 3, 4].map(messageId)
    );
    expect(messages(queryClient)[3]).toMatchObject({body: '', ...removal});
    expect(listed(queryClient)[0]?.lastMessage).toMatchObject({
      id: messageId(4),
      excerpt: null,
      ...removal
    });
    expect(
      queryClient.getQueryData<Conversation>(chatKeys.conversation(direct))?.lastMessage
    ).toMatchObject({excerpt: null, ...removal});
  });

  it('moves nothing, and leaves the unread count to the server: order, last activity and count stay', () => {
    const queryClient = cached();

    applyRemoval(queryClient, direct, messageId(4), removal);

    expect(listed(queryClient).map(conversation => conversation.id)).toEqual([direct, group]);
    expect(listed(queryClient)[0]).toMatchObject({
      unreadCount: 2,
      lastActivityAt: messageTime(4),
      lastMessage: {createdAt: messageTime(4), author: messageFixture(4).author}
    });
  });

  it('keeps the preview of a later message when an older one is removed', () => {
    const queryClient = cached();
    const list = queryClient.getQueryData(chatKeys.list());
    const conversation = queryClient.getQueryData(chatKeys.conversation(direct));

    applyRemoval(queryClient, direct, messageId(2), removal);

    expect(messages(queryClient)[1]).toMatchObject({body: '', ...removal});
    expect(queryClient.getQueryData(chatKeys.list())).toBe(list);
    expect(queryClient.getQueryData(chatKeys.conversation(direct))).toBe(conversation);
  });

  it('shows the preview as removed even when the messages aren’t loaded', () => {
    const queryClient = cached();
    queryClient.removeQueries({queryKey: chatKeys.messages(direct)});

    applyRemoval(queryClient, direct, messageId(4), removal);

    expect(queryClient.getQueryData(chatKeys.messages(direct))).toBeUndefined();
    expect(listed(queryClient)[0]?.lastMessage).toMatchObject({excerpt: null, ...removal});
  });

  it('turns the quote of a reply still on its way into "Message deleted"', () => {
    const queryClient = cached();
    const quote = {
      state: 'visible' as const,
      id: messageId(4),
      author: messageFixture(4).author,
      excerpt: 'Message number 4',
      attachmentCount: 0
    };
    const reply: OutboxEntry = {
      id: 'outbox:1',
      key: '1',
      body: 'Sure',
      attachments: [],
      replyTo: quote,
      createdAt: messageTime(5),
      status: 'sending'
    };
    const other: OutboxEntry = {...reply, id: 'outbox:2', key: '2', replyTo: null};
    queryClient.setQueryData(chatKeys.outbox(direct), [reply, other]);

    applyRemoval(queryClient, direct, messageId(4), removal);

    const [pending, plain] = queryClient.getQueryData<OutboxEntry[]>(chatKeys.outbox(direct)) ?? [];
    expect(pending?.replyTo).toEqual({...quote, state: 'deleted', excerpt: null});
    expect(plain).toBe(other);
  });

  it('changes nothing for a conversation that isn’t cached', () => {
    const queryClient = cached();
    const list = queryClient.getQueryData(chatKeys.list());

    applyRemoval(queryClient, conversationId(9), messageId(4), removal);

    expect(queryClient.getQueryData(chatKeys.list())).toBe(list);
    expect(queryClient.getQueryData(chatKeys.messages(conversationId(9)))).toBeUndefined();
  });
});

describe('messageArrived', () => {
  /** A query client with an empty group chat, open, and in the list unless `inList` is false. */
  function emptyGroup({inList = true}: {inList?: boolean} = {}) {
    const queryClient = new QueryClient();
    const empty = groupChatFixture(2, {lastMessage: null, lastReadMessageId: null});
    if (inList) {
      queryClient.setQueryData<ConversationsData>(chatKeys.list(), {
        pages: [conversationsPageFixture([directFixture(1), empty])],
        pageParams: [null]
      });
    }
    queryClient.setQueryData<Conversation>(chatKeys.conversation(group), empty);
    return queryClient;
  }
  const open = (queryClient: QueryClient) =>
    queryClient.getQueryData<Conversation>(chatKeys.conversation(group));
  const inGroup = (n: number, fields: Parameters<typeof messageFixture>[1] = {}) =>
    messageFixture(n, {conversationId: group, ...fields});

  it('gives the open conversation someone else’s message as its last, as the list has it', () => {
    const queryClient = emptyGroup();

    messageArrived(queryClient, inGroup(5), {isOwn: false, isShown: false, excerpt: 'Hello'});

    const last = {id: messageId(5), excerpt: 'Hello', author: messageFixture(5).author};
    expect(open(queryClient)).toMatchObject({
      lastMessage: last,
      lastActivityAt: messageTime(5),
      unreadCount: 1,
      lastReadMessageId: null
    });
    expect(listed(queryClient)[0]).toMatchObject({id: group, lastMessage: last, unreadCount: 1});
  });

  it('gives the open conversation the reader’s own message as its last, read', () => {
    const queryClient = emptyGroup();
    const own = inGroup(5, {author: summaryOf(owner)});

    messageArrived(queryClient, own, {isOwn: true, isShown: true, excerpt: 'Hello'});

    expect(open(queryClient)).toMatchObject({
      lastMessage: {id: messageId(5), excerpt: 'Hello'},
      lastActivityAt: messageTime(5),
      unreadCount: 0,
      lastReadMessageId: messageId(5)
    });
  });

  it('keeps the open conversation up to date when the list isn’t loaded', () => {
    const queryClient = emptyGroup({inList: false});

    messageArrived(queryClient, inGroup(5), {isOwn: false, isShown: true, excerpt: 'Hello'});

    // Shown, so it will be read: nothing more is unread.
    expect(open(queryClient)).toMatchObject({
      lastMessage: {id: messageId(5)},
      unreadCount: 0
    });
  });
});
