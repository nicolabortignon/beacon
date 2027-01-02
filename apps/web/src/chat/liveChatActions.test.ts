import type {ConversationMessage, ReactionSummary} from '@beacon/core';
import {createRealtimeClient} from '@beacon/realtime';
import {InfiniteQueryObserver, type QueryClient, QueryObserver} from '@tanstack/react-query';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  chatKeys,
  type ConversationsData,
  listedConversations,
  type MessagesData,
  messagesInOrder,
  messagesQuery
} from '../lib/chat';
import {unreadCountsQuery} from '../lib/notifications';
import {createQueryClient} from '../lib/queryClient';
import {trackLocalChange} from '../posts/engagement/localChanges';
import {
  conversationId,
  conversationsPageFixture,
  directFixture,
  messageFixture,
  messageId,
  messagesPageFixture,
  messageTime,
  owner
} from '../test/chatFixtures';
import {latestSocket} from '../test/fakeWebSocket';
import {summaryOf} from '../test/fixtures';
import {json, mockApi} from '../test/mockApi';
import {messageReactionKey} from './chatCache';
import {routeChatEvents} from './liveChat';

// Bellatrix, part 4's events on the web: edits, reactions, and deletions reaching quotes.

const direct = conversationId(1);

const reactions = (fields: Partial<ReactionSummary> = {}): ReactionSummary => ({
  counts: {like: 2, love: 0, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0},
  total: 2,
  viewerReaction: 'like',
  ...fields
});

/** Message 1, Theo's, and message 2, the reader's reply quoting it. */
const quoted = messageFixture(1, {body: 'Lunch at noon?', reactions: reactions()});
const reply = messageFixture(2, {
  author: summaryOf(owner),
  body: 'Sure',
  replyTo: {
    state: 'visible',
    id: messageId(1),
    author: quoted.author,
    excerpt: 'Lunch at noon?',
    attachmentCount: 0
  }
});

let cleanUp: (() => void)[] = [];

afterEach(() => {
  for (const clean of cleanUp) clean();
  cleanUp = [];
});

/** A live connection whose chat events go into a query client showing the one-to-one. */
async function setUp(messages: ConversationMessage[] = [quoted, reply]) {
  const conversation = directFixture(1, {
    lastMessage: {...directFixture().lastMessage!, id: messageId(1), excerpt: 'Lunch at noon?'}
  });
  const api = mockApi({
    routes: {
      'GET /api/v1/conversations': () => json(conversationsPageFixture([conversation])),
      'GET /api/v1/conversations/:id/messages': () => json(messagesPageFixture(messages)),
      'GET /api/v1/me/unread-counts': () => json({notifications: 0, chat: 0})
    }
  });
  const queryClient = createQueryClient({maxRetries: 0});
  queryClient.setQueryData<ConversationsData>(chatKeys.list(), {
    pages: [conversationsPageFixture([conversation])],
    pageParams: [null]
  });
  const counts = new QueryObserver(queryClient, unreadCountsQuery);
  cleanUp.push(counts.subscribe(() => {}));
  const client = createRealtimeClient({baseUrl: 'http://localhost:3000', auth: {kind: 'cookie'}});
  const stop = routeChatEvents(client, queryClient, {readerId: owner.id, random: () => 0});
  client.start();
  const socket = latestSocket();
  socket.ready();
  const observer = new InfiniteQueryObserver(queryClient, messagesQuery(direct));
  cleanUp.push(observer.subscribe(() => {}));
  await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
  cleanUp.push(() => {
    stop();
    client.stop();
    queryClient.clear();
  });
  const messagesAsked = () => api.calls('GET /api/v1/conversations/:id/messages').length;
  return {api, queryClient, socket, messagesAsked};
}

/**
 * A reload of the messages on its way, as after a reconnect's resync, that answers only when
 * `answer` is called; until then any later one answers at once.
 */
async function reloadOnItsWay(
  {api, queryClient, messagesAsked}: Awaited<ReturnType<typeof setUp>>,
  messages: ConversationMessage[] = [quoted, reply]
) {
  let answer: () => void = () => {};
  api.on(
    'GET /api/v1/conversations/:id/messages',
    () =>
      new Promise<Response>(resolve => {
        answer = () => resolve(json(messagesPageFixture(messages)));
      })
  );
  const asked = messagesAsked();
  void queryClient.invalidateQueries({queryKey: chatKeys.messages(direct)});
  await vi.waitFor(() => expect(messagesAsked()).toBe(asked + 1));
  api.on('GET /api/v1/conversations/:id/messages', () => json(messagesPageFixture(messages)));
  return {asked, answer: () => answer()};
}

const cached = (queryClient: QueryClient) =>
  messagesInOrder(queryClient.getQueryData<MessagesData>(chatKeys.messages(direct)));
const listed = (queryClient: QueryClient) =>
  listedConversations(queryClient.getQueryData<ConversationsData>(chatKeys.list()));

describe('message.updated', () => {
  it('puts the new body and "Edited" in place, in quotes of it, and in the list’s preview', async () => {
    const {queryClient, socket} = await setUp();

    socket.send('message.updated', {
      conversationId: direct,
      messageId: messageId(1),
      body: 'Lunch at **one**?',
      excerpt: 'Lunch at one?',
      editedAt: messageTime(9)
    });

    await vi.waitFor(() =>
      expect(cached(queryClient)[0]).toMatchObject({
        body: 'Lunch at **one**?',
        editedAt: messageTime(9),
        // What the reader's own reaction was stays.
        reactions: reactions()
      })
    );
    expect(cached(queryClient)[1]?.replyTo).toMatchObject({state: 'visible', excerpt: 'Lunch at one?'});
    expect(listed(queryClient)[0]?.lastMessage?.excerpt).toBe('Lunch at one?');
  });

  it('leaves a message deleted meanwhile as its tombstone', async () => {
    const tombstone = messageFixture(1, {body: '', deletedAt: messageTime(8)});
    const {queryClient, socket} = await setUp([tombstone]);

    socket.send('message.updated', {
      conversationId: direct,
      messageId: messageId(1),
      body: 'Back from the dead',
      excerpt: 'Back from the dead',
      editedAt: messageTime(9)
    });

    await new Promise(resolve => setTimeout(resolve, 20));
    expect(cached(queryClient)[0]).toEqual(tombstone);
  });
});

describe('message.deleted', () => {
  it('turns quotes of the message into "Message deleted", and the tombstone loses its reactions', async () => {
    const {queryClient, socket} = await setUp();

    socket.send('message.deleted', {
      conversationId: direct,
      messageId: messageId(1),
      deletedAt: messageTime(9),
      removedByModerator: false
    });

    await vi.waitFor(() =>
      expect(cached(queryClient)[1]?.replyTo).toEqual({
        state: 'deleted',
        id: messageId(1),
        author: quoted.author,
        excerpt: null,
        attachmentCount: 0
      })
    );
    expect(cached(queryClient)[0]).toMatchObject({body: '', replyTo: null, reactions: {total: 0}});
  });
});

describe('message.reactions.changed', () => {
  it('takes the counts and keeps the reader’s own reaction', async () => {
    const {queryClient, socket} = await setUp();
    const counts = {...reactions().counts, like: 2, love: 3};

    socket.send('message.reactions.changed', {
      conversationId: direct,
      messageId: messageId(1),
      counts,
      total: 5
    });

    await vi.waitFor(() =>
      expect(cached(queryClient)[0]?.reactions).toEqual({counts, total: 5, viewerReaction: 'like'})
    );
  });

  it('waits for the reader’s own change on its way, then loads the messages again if they differ', async () => {
    const {queryClient, socket, messagesAsked} = await setUp();
    const asked = messagesAsked();
    let settle: () => void = () => {};
    trackLocalChange(
      queryClient,
      messageReactionKey(messageId(1)),
      new Promise<void>(resolve => {
        settle = resolve;
      })
    );

    socket.send('message.reactions.changed', {
      conversationId: direct,
      messageId: messageId(1),
      counts: {...reactions().counts, love: 1},
      total: 3
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(cached(queryClient)[0]?.reactions).toEqual(reactions());

    settle();
    await vi.waitFor(() => expect(messagesAsked()).toBe(asked + 1));
  });

  it('starts a reload that was on its way again once the counts are in', async () => {
    const setup = await setUp();
    const {queryClient, socket, messagesAsked} = setup;
    const reload = await reloadOnItsWay(setup);

    socket.send('message.reactions.changed', {
      conversationId: direct,
      messageId: messageId(1),
      counts: {...reactions().counts, love: 1},
      total: 3
    });

    // The reload is cancelled for the counts to go in, then asked again: it may bring more.
    await vi.waitFor(() => expect(messagesAsked()).toBe(reload.asked + 2));
    reload.answer();
    await vi.waitFor(() =>
      expect(queryClient.getQueryState(chatKeys.messages(direct))?.fetchStatus).toBe('idle')
    );
  });
});

describe('message.own_reaction.changed', () => {
  it('shows the reaction the reader gave on another device', async () => {
    const {queryClient, socket} = await setUp();

    socket.send('message.own_reaction.changed', {
      conversationId: direct,
      messageId: messageId(1),
      reaction: null
    });

    await vi.waitFor(() => expect(cached(queryClient)[0]?.reactions.viewerReaction).toBeNull());
    // The counts come with message.reactions.changed.
    expect(cached(queryClient)[0]?.reactions.total).toBe(2);
  });

  it('starts a reload that was on its way again once the reaction is in', async () => {
    const setup = await setUp();
    const {socket, messagesAsked} = setup;
    const reload = await reloadOnItsWay(setup);

    socket.send('message.own_reaction.changed', {
      conversationId: direct,
      messageId: messageId(1),
      reaction: null
    });

    await vi.waitFor(() => expect(messagesAsked()).toBe(reload.asked + 2));
    reload.answer();
  });
});
