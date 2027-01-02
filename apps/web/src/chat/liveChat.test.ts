import type {Conversation} from '@beacon/core';
import {createRealtimeClient} from '@beacon/realtime';
import {
  InfiniteQueryObserver,
  type QueryClient,
  type QueryKey,
  QueryObserver
} from '@tanstack/react-query';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  chatKeys,
  conversationQuery,
  type ConversationsData,
  conversationsQuery,
  listedConversations,
  type MessagesData,
  messagesInOrder,
  messagesQuery
} from '../lib/chat';
import {notificationKeys, unreadCountsQuery} from '../lib/notifications';
import {createQueryClient} from '../lib/queryClient';
import {
  conversationId,
  conversationsPageFixture,
  directFixture,
  groupChatFixture,
  messageFixture,
  messageId,
  messagesPageFixture,
  messageTime,
  owner
} from '../test/chatFixtures';
import {latestSocket} from '../test/fakeWebSocket';
import {summaryOf} from '../test/fixtures';
import {fileFixture, imageFixture} from '../test/mediaFixtures';
import {json, mockApi} from '../test/mockApi';
import {conversationItem} from './conversationItem';
import {routeChatEvents} from './liveChat';

const direct = conversationId(1);
const group = conversationId(2);

let cleanUp: (() => void)[] = [];

afterEach(() => {
  for (const clean of cleanUp) clean();
  cleanUp = [];
  setVisibility('visible');
});

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {value: state, configurable: true});
}

/** A live connection whose chat events are routed into a query client holding the list. */
async function setUp(conversations = [groupChatFixture(), directFixture()]) {
  const api = mockApi({
    routes: {
      'GET /api/v1/conversations': () => json(conversationsPageFixture(conversations)),
      'GET /api/v1/conversations/:id': ({params}) =>
        json(params.id === group ? groupChatFixture() : directFixture()),
      'GET /api/v1/conversations/:id/messages': () =>
        json(messagesPageFixture([messageFixture(1)])),
      'GET /api/v1/me/unread-counts': () => json({notifications: 0, chat: 1})
    }
  });
  const queryClient = createQueryClient({maxRetries: 0});
  queryClient.setQueryData<ConversationsData>(chatKeys.list(), {
    pages: [conversationsPageFixture(conversations)],
    pageParams: [null]
  });
  // The app frame always shows the badge's counts (LiveUnreadCounts).
  const counts = new QueryObserver(queryClient, unreadCountsQuery);
  cleanUp.push(counts.subscribe(() => {}));
  const client = createRealtimeClient({baseUrl: 'http://localhost:3000', auth: {kind: 'cookie'}});
  const stop = routeChatEvents(client, queryClient, {readerId: owner.id, random: () => 0});
  client.start();
  const socket = latestSocket();
  socket.ready();
  await vi.waitFor(() => expect(counts.getCurrentResult().isSuccess).toBe(true));
  cleanUp.push(() => {
    stop();
    client.stop();
    queryClient.clear();
  });
  return {api, queryClient, socket, countsAsked: () => countCalls(api) - 1};
}

/** Requests for the badge's counts. */
const countCalls = (api: ReturnType<typeof mockApi>) =>
  api.calls('GET /api/v1/me/unread-counts').length;

/** Opens a conversation's page, as far as the caches go: its messages are loaded and observed. */
async function showConversation(queryClient: QueryClient, id: string) {
  const observer = new InfiniteQueryObserver(queryClient, messagesQuery(id));
  cleanUp.push(observer.subscribe(() => {}));
  await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
}

const listed = (queryClient: QueryClient) =>
  listedConversations(queryClient.getQueryData<ConversationsData>(chatKeys.list()));
const messageIds = (queryClient: QueryClient, id: string) =>
  messagesInOrder(queryClient.getQueryData<MessagesData>(chatKeys.messages(id))).map(m => m.id);
const cachedMessages = (queryClient: QueryClient, id: string) =>
  queryClient.getQueryData<MessagesData>(chatKeys.messages(id));
const isInvalidated = (queryClient: QueryClient, key: QueryKey) =>
  queryClient.getQueryState(key)?.isInvalidated ?? false;

describe('message.created', () => {
  it('counts someone else’s message as unread where it isn’t shown, and moves it to the top', async () => {
    const {queryClient, socket, countsAsked} = await setUp();

    const message = messageFixture(5, {conversationId: direct, body: 'Are you *free*?'});
    socket.send('message.created', {conversationId: direct, message});

    await vi.waitFor(() => expect(listed(queryClient)[0]?.id).toBe(direct));
    expect(listed(queryClient)[0]).toMatchObject({
      unreadCount: 1,
      lastActivityAt: message.createdAt,
      lastMessage: {id: messageId(5), excerpt: 'Are you free?', author: message.author}
    });
    expect(listed(queryClient)[1]?.id).toBe(group);
    // Nothing was unread there: the badge may have changed.
    await vi.waitFor(() => expect(countsAsked()).toBe(1));
  });

  it('previews a message with only attachments by counting them', async () => {
    const {queryClient, socket} = await setUp();

    const message = messageFixture(5, {
      conversationId: direct,
      body: '',
      attachments: [imageFixture(1), fileFixture(2)]
    });
    socket.send('message.created', {conversationId: direct, message});

    await vi.waitFor(() => expect(listed(queryClient)[0]?.id).toBe(direct));
    expect(listed(queryClient)[0]?.lastMessage).toMatchObject({excerpt: null, attachmentCount: 2});
    expect(conversationItem(listed(queryClient)[0]!, owner.id).excerpt).toBe('2 attachments');
  });

  it('counts up to 100 from 99', async () => {
    const {queryClient, socket} = await setUp([directFixture(1, {unreadCount: 99})]);

    socket.send('message.created', {
      conversationId: direct,
      message: messageFixture(5, {conversationId: direct})
    });

    await vi.waitFor(() => expect(listed(queryClient)[0]?.unreadCount).toBe(100));
  });

  it('stops counting at 100, which stands for "99+"', async () => {
    const {queryClient, socket} = await setUp([directFixture(1, {unreadCount: 100})]);

    socket.send('message.created', {
      conversationId: direct,
      message: messageFixture(5, {conversationId: direct})
    });

    await vi.waitFor(() => expect(listed(queryClient)[0]?.lastMessage?.id).toBe(messageId(5)));
    expect(listed(queryClient)[0]?.unreadCount).toBe(100);
  });

  it('leaves the badge alone where something was unread already', async () => {
    const {queryClient, socket, countsAsked} = await setUp([directFixture(1, {unreadCount: 2})]);

    socket.send('message.created', {
      conversationId: direct,
      message: messageFixture(5, {conversationId: direct})
    });

    await vi.waitFor(() => expect(listed(queryClient)[0]?.unreadCount).toBe(3));
    expect(isInvalidated(queryClient, notificationKeys.unreadCounts())).toBe(false);
    expect(countsAsked()).toBe(0);
  });

  it('adds the message to an open conversation, once, without counting it', async () => {
    const {queryClient, socket, countsAsked} = await setUp();
    await showConversation(queryClient, direct);

    const message = messageFixture(5, {conversationId: direct});
    socket.send('message.created', {conversationId: direct, message});
    socket.send('message.created', {conversationId: direct, message});

    await vi.waitFor(() =>
      expect(messageIds(queryClient, direct)).toEqual([messageId(1), messageId(5)])
    );
    expect(listed(queryClient)[0]).toMatchObject({id: direct, unreadCount: 0});
    expect(countsAsked()).toBe(0);
  });

  it('counts a message in an open conversation in a hidden tab', async () => {
    const {queryClient, socket} = await setUp();
    await showConversation(queryClient, direct);
    setVisibility('hidden');

    socket.send('message.created', {
      conversationId: direct,
      message: messageFixture(5, {conversationId: direct})
    });

    await vi.waitFor(() => expect(listed(queryClient)[0]?.unreadCount).toBe(1));
    expect(messageIds(queryClient, direct)).toEqual([messageId(1), messageId(5)]);
  });

  it('counts the reader’s own message, from another device, as reading the conversation', async () => {
    const {queryClient, socket, countsAsked} = await setUp([directFixture(1, {unreadCount: 4})]);

    socket.send('message.created', {
      conversationId: direct,
      message: messageFixture(5, {conversationId: direct, author: summaryOf(owner)})
    });

    await vi.waitFor(() => expect(listed(queryClient)[0]?.unreadCount).toBe(0));
    expect(listed(queryClient)[0]?.lastReadMessageId).toBe(messageId(5));
    await vi.waitFor(() => expect(countsAsked()).toBe(1));
  });

  it('doesn’t count a message deleted by the time it arrives: it comes as its tombstone', async () => {
    const {queryClient, socket, countsAsked} = await setUp();

    // A replayed event brings the message as it is now.
    const message = messageFixture(5, {
      conversationId: direct,
      body: '',
      deletedAt: messageTime(30),
      removedByModerator: true
    });
    socket.send('message.created', {conversationId: direct, message});

    await vi.waitFor(() => expect(listed(queryClient)[0]?.id).toBe(direct));
    expect(listed(queryClient)[0]).toMatchObject({
      unreadCount: 0,
      lastMessage: {
        id: messageId(5),
        excerpt: null,
        deletedAt: messageTime(30),
        removedByModerator: true
      }
    });
    expect(isInvalidated(queryClient, notificationKeys.unreadCounts())).toBe(false);
    expect(countsAsked()).toBe(0);
  });

  it('loads the list again for a conversation it doesn’t have', async () => {
    const {queryClient, socket} = await setUp([groupChatFixture()]);

    socket.send('message.created', {
      conversationId: direct,
      message: messageFixture(5, {conversationId: direct})
    });

    await vi.waitFor(() => expect(isInvalidated(queryClient, chatKeys.list())).toBe(true));
  });
});

describe('message.deleted', () => {
  const removal = {deletedAt: messageTime(30), removedByModerator: true};
  const removed = (n: number) => messageFixture(n, {body: '', ...removal});
  const deleted = (n: number, id = direct) => ({
    conversationId: id,
    messageId: messageId(n),
    ...removal
  });
  /** The one-to-one with message 5, someone else's, as its last message, unread. */
  const unreadFive = (fields: Partial<Conversation> = {}) =>
    directFixture(1, {
      lastMessage: {...directFixture().lastMessage!, id: messageId(5), createdAt: messageTime(5)},
      lastActivityAt: messageTime(5),
      unreadCount: 1,
      ...fields
    });

  it('puts a removed message in its place as a tombstone, and the preview says it was removed', async () => {
    const {queryClient, socket, countsAsked} = await setUp();
    await showConversation(queryClient, direct);

    socket.send('message.deleted', deleted(1));

    await vi.waitFor(() =>
      expect(messagesInOrder(cachedMessages(queryClient, direct))).toEqual([removed(1)])
    );
    expect(listed(queryClient).map(conversation => conversation.id)).toEqual([group, direct]);
    expect(listed(queryClient)[1]).toMatchObject({
      unreadCount: 0,
      lastActivityAt: messageTime(1),
      lastMessage: {id: messageId(1), excerpt: null, ...removal}
    });
    // The reader had read it: nothing to ask again.
    expect(isInvalidated(queryClient, chatKeys.list())).toBe(false);
    expect(countsAsked()).toBe(0);
  });

  it('has the list and the badge loaded again when the reader hadn’t read it, and takes the server’s count', async () => {
    const {api, queryClient, socket, countsAsked} = await setUp([unreadFive()]);
    const list = new InfiniteQueryObserver(queryClient, conversationsQuery);
    cleanUp.push(list.subscribe(() => {}));
    const server = unreadFive({
      unreadCount: 0,
      lastMessage: {...unreadFive().lastMessage!, excerpt: null, ...removal}
    });
    api.on('GET /api/v1/conversations', () => json(conversationsPageFixture([server])));
    api.on('GET /api/v1/me/unread-counts', () => json({notifications: 0, chat: 0}));

    socket.send('message.deleted', deleted(5));

    await vi.waitFor(() => expect(listed(queryClient)[0]?.unreadCount).toBe(0));
    expect(listed(queryClient)[0]?.lastMessage).toMatchObject({excerpt: null, ...removal});
    await vi.waitFor(() => expect(countsAsked()).toBe(1));
    expect(queryClient.getQueryData(notificationKeys.unreadCounts())).toEqual({
      notifications: 0,
      chat: 0
    });
  });

  it('has an open conversation loaded again too', async () => {
    const {queryClient, socket} = await setUp([unreadFive()]);
    queryClient.setQueryData(chatKeys.conversation(direct), unreadFive());

    socket.send('message.deleted', deleted(5));

    await vi.waitFor(() => {
      expect(isInvalidated(queryClient, chatKeys.conversation(direct))).toBe(true);
      expect(isInvalidated(queryClient, chatKeys.list())).toBe(true);
    });
  });

  it('asks nothing again for a message the reader read, or wrote', async () => {
    const own = unreadFive({
      lastMessage: {...unreadFive().lastMessage!, author: summaryOf(owner)},
      lastReadMessageId: messageId(1)
    });
    const {queryClient, socket, countsAsked} = await setUp([
      own,
      groupChatFixture(2, {unreadCount: 3})
    ]);

    socket.send('message.deleted', deleted(5));
    // Read: the group's last read message is 2.
    socket.send('message.deleted', deleted(2, group));

    await vi.waitFor(() =>
      expect(listed(queryClient).map(conversation => conversation.lastMessage?.deletedAt)).toEqual([
        removal.deletedAt,
        removal.deletedAt
      ])
    );
    expect(isInvalidated(queryClient, chatKeys.list())).toBe(false);
    expect(countsAsked()).toBe(0);
  });

  it('asks only for the badge when nothing of the conversation is cached', async () => {
    const {queryClient, socket, countsAsked} = await setUp([groupChatFixture()]);

    socket.send('message.deleted', deleted(5));

    await vi.waitFor(() => expect(countsAsked()).toBe(1));
    expect(isInvalidated(queryClient, chatKeys.list())).toBe(false);
  });

  it('isn’t undone by a check of the messages that was on its way', async () => {
    let answer: (response: Response) => void = () => {};
    const {api, queryClient, socket} = await setUp();
    await showConversation(queryClient, direct);
    api.on(
      'GET /api/v1/conversations/:id/messages',
      () => new Promise<Response>(resolve => (answer = resolve))
    );
    void queryClient.refetchQueries({queryKey: chatKeys.messages(direct)});
    await vi.waitFor(() =>
      expect(api.calls('GET /api/v1/conversations/:id/messages')).toHaveLength(2)
    );

    socket.send('message.deleted', deleted(1));
    // The check started before the removal: it would bring the message back. It's asked again.
    api.on('GET /api/v1/conversations/:id/messages', () => json(messagesPageFixture([removed(1)])));
    answer(json(messagesPageFixture([messageFixture(1)])));

    await vi.waitFor(() =>
      expect(api.calls('GET /api/v1/conversations/:id/messages')).toHaveLength(3)
    );
    await vi.waitFor(() =>
      expect(queryClient.getQueryState(chatKeys.messages(direct))?.fetchStatus).toBe('idle')
    );
    expect(messagesInOrder(cachedMessages(queryClient, direct))).toEqual([removed(1)]);
  });
});

describe('conversation.updated', () => {
  it('loads the conversation, its people and the list again', async () => {
    const {queryClient, socket} = await setUp();
    queryClient.setQueryData(chatKeys.conversation(group), groupChatFixture());
    queryClient.setQueryData(chatKeys.members(group), {items: []});

    socket.send('conversation.updated', {conversationId: group});

    await vi.waitFor(() => {
      expect(isInvalidated(queryClient, chatKeys.conversation(group))).toBe(true);
      expect(isInvalidated(queryClient, chatKeys.members(group))).toBe(true);
      expect(isInvalidated(queryClient, chatKeys.list())).toBe(true);
    });
  });
});

describe('conversation.membership.changed', () => {
  it('loads the list and the conversation again when the reader is added', async () => {
    const {queryClient, socket} = await setUp();
    queryClient.setQueryData(chatKeys.conversation(group), groupChatFixture());

    socket.send('conversation.membership.changed', {conversationId: group, role: 'admin'});

    await vi.waitFor(() => {
      expect(isInvalidated(queryClient, chatKeys.list())).toBe(true);
      expect(isInvalidated(queryClient, chatKeys.conversation(group))).toBe(true);
    });
  });

  it('drops a conversation the reader left or was removed from', async () => {
    const {queryClient, socket, countsAsked} = await setUp();
    queryClient.setQueryData(chatKeys.conversation(group), groupChatFixture());
    queryClient.setQueryData<MessagesData>(chatKeys.messages(group), {
      pages: [messagesPageFixture([messageFixture(1, {conversationId: group})])],
      pageParams: [null]
    });

    socket.send('conversation.membership.changed', {conversationId: group, role: null});

    expect(listed(queryClient).map(conversation => conversation.id)).toEqual([direct]);
    expect(queryClient.getQueryData(chatKeys.conversation(group))).toBeUndefined();
    expect(queryClient.getQueryData(chatKeys.messages(group))).toBeUndefined();
    await vi.waitFor(() => expect(countsAsked()).toBe(1));
  });

  it('has an open conversation load again, to find it isn’t available', async () => {
    const {api, queryClient, socket} = await setUp();
    const observer = new QueryObserver(queryClient, conversationQuery(group));
    cleanUp.push(observer.subscribe(() => {}));
    await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
    api.on('GET /api/v1/conversations/:id', () => json({}, {status: 404}));

    socket.send('conversation.membership.changed', {conversationId: group, role: null});

    await vi.waitFor(() => expect(observer.getCurrentResult().isError).toBe(true));
  });
});

describe('resync', () => {
  it('loads all of chat again', async () => {
    const {queryClient, socket} = await setUp();
    const list = new InfiniteQueryObserver(queryClient, conversationsQuery);
    cleanUp.push(list.subscribe(() => {}));
    queryClient.setQueryData(chatKeys.conversation(group), groupChatFixture());

    socket.send('resync', {});

    await vi.waitFor(() =>
      expect(isInvalidated(queryClient, chatKeys.conversation(group))).toBe(true)
    );
  });
});
