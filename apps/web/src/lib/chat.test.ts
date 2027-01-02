import {CLIENT_HEADER, IDEMPOTENCY_KEY_HEADER} from '@beacon/core';
import {describe, expect, it, vi} from 'vitest';
import {messageFixture, messageId, messagesPageFixture} from '../test/chatFixtures';
import {json} from '../test/mockApi';
import {
  chatApi,
  chatKeys,
  type MessagesData,
  messagesInOrder,
  messagesQuery,
  newestMessage
} from './chat';

/** Answers every request with `response`, and keeps the requests. */
function answerWith(response: () => Response) {
  const requests: Request[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(input instanceof Request ? input : new Request(input, init));
      return response();
    })
  );
  return requests;
}

const pathOf = (request: Request | undefined) => new URL(request?.url ?? '').pathname;
const queryOf = (request: Request | undefined) => [...new URL(request?.url ?? '').searchParams];

describe('chatApi', () => {
  it('lists conversations and pages of messages, 20 at a time', async () => {
    const requests = answerWith(() => json({items: [], nextCursor: null, olderCursor: null}));

    await chatApi.list({cursor: null});
    await chatApi.list({cursor: 'c2'});
    await chatApi.messages('c/1', {before: null});
    await chatApi.messages('c1', {before: 'm9'});

    expect(pathOf(requests[0])).toBe('/api/v1/conversations');
    expect(queryOf(requests[0])).toEqual([['limit', '20']]);
    expect(queryOf(requests[1])).toEqual([
      ['cursor', 'c2'],
      ['limit', '20']
    ]);
    expect(pathOf(requests[2])).toBe('/api/v1/conversations/c%2F1/messages');
    expect(queryOf(requests[2])).toEqual([['limit', '20']]);
    expect(queryOf(requests[3])).toEqual([
      ['before', 'm9'],
      ['limit', '20']
    ]);
  });

  it('reads a conversation and its people', async () => {
    const requests = answerWith(() => json({items: []}));

    await chatApi.get('c1');
    await chatApi.members('c1');

    expect(requests.map(request => [request.method, pathOf(request)])).toEqual([
      ['GET', '/api/v1/conversations/c1'],
      ['GET', '/api/v1/conversations/c1/members']
    ]);
  });

  it('starts one-to-ones and groups, naming the client', async () => {
    const requests = answerWith(() => json({}));

    await chatApi.startDirect('u1');
    await chatApi.create({memberIds: ['u1', 'u2'], name: 'Launch'});

    const [direct, group] = requests;
    expect(direct?.method).toBe('POST');
    expect(pathOf(direct)).toBe('/api/v1/conversations/direct');
    expect(await direct?.json()).toEqual({userId: 'u1'});
    expect(direct?.headers.get(CLIENT_HEADER)).toBe('web');
    expect(pathOf(group)).toBe('/api/v1/conversations');
    expect(await group?.json()).toEqual({memberIds: ['u1', 'u2'], name: 'Launch'});
  });

  it('sends a message with its idempotency key', async () => {
    const requests = answerWith(() => json(messageFixture(1), {status: 201}));

    await chatApi.send('c1', {body: 'Hello'}, 'key-1');

    const [send] = requests;
    expect(send?.method).toBe('POST');
    expect(pathOf(send)).toBe('/api/v1/conversations/c1/messages');
    expect(send?.headers.get(IDEMPOTENCY_KEY_HEADER)).toBe('key-1');
    expect(send?.headers.get(CLIENT_HEADER)).toBe('web');
    expect(await send?.json()).toEqual({body: 'Hello'});
  });

  it('sends a message’s attachments, in order, with no text if need be', async () => {
    const requests = answerWith(() => json(messageFixture(1), {status: 201}));
    const attachments = [{id: 'up-1', altText: 'The new office'}, {id: 'up-2'}];

    await chatApi.send('c1', {body: '', attachments}, 'key-2');

    expect(await requests[0]?.json()).toEqual({body: '', attachments});
  });

  it('marks read up to a message, and leaves a group', async () => {
    const requests = answerWith(() => json({notifications: 0, chat: 0}));

    await chatApi.markRead('c1', 'm5');
    await chatApi.removeMember('c1', 'me');

    const [read, leave] = requests;
    expect(read?.method).toBe('POST');
    expect(pathOf(read)).toBe('/api/v1/conversations/c1/read');
    expect(await read?.json()).toEqual({upTo: 'm5'});
    expect(leave?.method).toBe('DELETE');
    expect(pathOf(leave)).toBe('/api/v1/conversations/c1/members/me');
  });

  it('adds people to a group, sharing its history only when asked', async () => {
    const requests = answerWith(() => json({items: []}));

    await chatApi.addMembers('c1', {userIds: ['u1', 'u2'], shareHistory: true});
    await chatApi.addMembers('c1', {userIds: ['u3']});

    const [shared, plain] = requests;
    expect(shared?.method).toBe('POST');
    expect(pathOf(shared)).toBe('/api/v1/conversations/c1/members');
    expect(shared?.headers.get(CLIENT_HEADER)).toBe('web');
    expect(await shared?.json()).toEqual({userIds: ['u1', 'u2'], shareHistory: true});
    // Left out, the server shares nothing.
    expect(await plain?.json()).toEqual({userIds: ['u3']});
  });
});

describe('chatApi for a message’s actions', () => {
  it('edits and deletes a message', async () => {
    const requests = answerWith(() => json(messageFixture(1)));

    await chatApi.edit('c1', 'm/5', 'Lunch at one?');
    await chatApi.remove('c1', 'm5').catch(() => {});

    const [edit, remove] = requests;
    expect(edit?.method).toBe('PATCH');
    expect(pathOf(edit)).toBe('/api/v1/conversations/c1/messages/m%2F5');
    expect(await edit?.json()).toEqual({body: 'Lunch at one?'});
    expect(remove?.method).toBe('DELETE');
    expect(pathOf(remove)).toBe('/api/v1/conversations/c1/messages/m5');
  });

  it('sets and clears the reader’s reaction, and lists who reacted', async () => {
    const requests = answerWith(() => json({items: [], nextCursor: null}));

    await chatApi.setReaction('c1', 'm5', 'love');
    await chatApi.clearReaction('c1', 'm5');
    await chatApi.reactors('c1', 'm5', {type: 'like', cursor: 'r2'});
    await chatApi.reactors('c1', 'm5', {type: null, cursor: null});

    const [set, clear, liked, all] = requests;
    expect([set?.method, pathOf(set)]).toEqual(['PUT', '/api/v1/conversations/c1/messages/m5/reaction']);
    expect(await set?.json()).toEqual({type: 'love'});
    expect([clear?.method, pathOf(clear)]).toEqual([
      'DELETE',
      '/api/v1/conversations/c1/messages/m5/reaction'
    ]);
    expect(pathOf(liked)).toBe('/api/v1/conversations/c1/messages/m5/reactions');
    expect(queryOf(liked)).toEqual([
      ['type', 'like'],
      ['cursor', 'r2']
    ]);
    expect(queryOf(all)).toEqual([]);
  });

  it('sends a reply with the ID of the message it answers', async () => {
    const requests = answerWith(() => json(messageFixture(2), {status: 201}));

    await chatApi.send('c1', {body: 'Sure', replyToId: messageId(1)}, 'key-1');

    expect(await requests[0]?.json()).toEqual({body: 'Sure', replyToId: messageId(1)});
  });
});

describe('the chat queries', () => {
  it('keeps the outbox outside everything the server says about chat', () => {
    expect(chatKeys.messages('c1').slice(0, 1)).toEqual(chatKeys.all);
    expect(chatKeys.list().slice(0, 1)).toEqual(chatKeys.all);
    expect(chatKeys.outbox('c1').slice(0, 1)).not.toEqual(chatKeys.all);
  });

  it('pages back in time: each next page is older', () => {
    const query = messagesQuery('c1');
    const newest = messagesPageFixture([messageFixture(3)], messageId(3));
    expect(query.getNextPageParam(newest, [newest], null, [null])).toBe(messageId(3));
    const oldest = messagesPageFixture([messageFixture(1)], null);
    expect(query.getNextPageParam(oldest, [newest, oldest], 'x', [null, 'x'])).toBeNull();
  });

  it('puts cached messages in order, oldest first, and finds the newest', () => {
    const data: MessagesData = {
      pages: [
        messagesPageFixture([messageFixture(3), messageFixture(4)], messageId(3)),
        messagesPageFixture([messageFixture(1), messageFixture(2)])
      ],
      pageParams: [null, messageId(3)]
    };
    expect(messagesInOrder(data).map(message => message.id)).toEqual(
      [1, 2, 3, 4].map(messageId)
    );
    expect(newestMessage(data)?.id).toBe(messageId(4));
    expect(messagesInOrder(undefined)).toEqual([]);
    expect(newestMessage(undefined)).toBeUndefined();
  });
});
