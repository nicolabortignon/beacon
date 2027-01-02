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
import {
  applyRemoval,
  type MessageRemoval,
  messagesWithRemoval,
  withoutExcerptOf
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
    createdAt: messageTime(4)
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

describe('withoutExcerptOf', () => {
  it('blanks the excerpt when the last message is the one removed', () => {
    expect(withoutExcerptOf(directFixture(), messageId(1)).lastMessage).toEqual({
      ...directFixture().lastMessage,
      excerpt: null
    });
  });

  it('leaves the conversation as it is for any other message', () => {
    const conversation = directFixture();
    expect(withoutExcerptOf(conversation, messageId(9))).toBe(conversation);
    const empty = directFixture(1, {lastMessage: null});
    expect(withoutExcerptOf(empty, messageId(1))).toBe(empty);
  });
});

describe('applyRemoval', () => {
  it('puts a tombstone in the cached messages and blanks the list’s preview of it', () => {
    const queryClient = cached();

    applyRemoval(queryClient, direct, messageId(4), removal);

    expect(messages(queryClient).map(message => message.id)).toEqual(
      [1, 2, 3, 4].map(messageId)
    );
    expect(messages(queryClient)[3]).toMatchObject({body: '', ...removal});
    expect(listed(queryClient)[0]?.lastMessage).toMatchObject({id: messageId(4), excerpt: null});
    expect(
      queryClient.getQueryData<Conversation>(chatKeys.conversation(direct))?.lastMessage?.excerpt
    ).toBeNull();
  });

  it('moves nothing: the list’s order, last activity and unread count stay', () => {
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

  it('blanks the preview even when the messages aren’t loaded', () => {
    const queryClient = cached();
    queryClient.removeQueries({queryKey: chatKeys.messages(direct)});

    applyRemoval(queryClient, direct, messageId(4), removal);

    expect(queryClient.getQueryData(chatKeys.messages(direct))).toBeUndefined();
    expect(listed(queryClient)[0]?.lastMessage?.excerpt).toBeNull();
  });

  it('changes nothing for a conversation that isn’t cached', () => {
    const queryClient = cached();
    const list = queryClient.getQueryData(chatKeys.list());

    applyRemoval(queryClient, conversationId(9), messageId(4), removal);

    expect(queryClient.getQueryData(chatKeys.list())).toBe(list);
    expect(queryClient.getQueryData(chatKeys.messages(conversationId(9)))).toBeUndefined();
  });
});
