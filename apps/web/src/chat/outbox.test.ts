import {IDEMPOTENCY_KEY_HEADER} from '@beacon/core';
import type {QueryClient} from '@tanstack/react-query';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {
  chatKeys,
  type ConversationsData,
  listedConversations,
  type MessagesData,
  messagesInOrder
} from '../lib/chat';
import {notificationKeys} from '../lib/notifications';
import {createQueryClient} from '../lib/queryClient';
import {toast} from '../lib/toast';
import {
  conversationId,
  conversationsPageFixture,
  directFixture,
  groupChatFixture,
  messageFixture,
  messageId,
  messagesPageFixture,
  owner
} from '../test/chatFixtures';
import {summaryOf} from '../test/fixtures';
import {fileFixture, imageFixture, mediaId} from '../test/mediaFixtures';
import {json, mockApi, type MockRequest, noContent, problem} from '../test/mockApi';
import {ApiProblemError} from '../lib/http';
import {addMessage} from './chatCache';
import {
  discardMessage,
  type OutboxEntry,
  retryMessage,
  sendMessage,
  sendRefusal
} from './outbox';

vi.mock('../lib/toast', () => ({toast: vi.fn(), closeAllToasts: vi.fn()}));

const SEND = 'POST /api/v1/conversations/:id/messages';
const DELETE_UPLOAD = 'DELETE /api/v1/uploads/:id';
const id = conversationId(1);

/** The server refusing `field` of a send, in `message`. */
function problemError(field: string, message: string) {
  return new ApiProblemError(422, {
    type: 'about:blank',
    title: 'Validation failed',
    status: 422,
    code: 'validation_failed',
    errors: [{field, message}]
  });
}

/** The server's answer to a send: message `n` from the reader, with the body sent. */
function sent(n: number) {
  return ({body}: MockRequest) =>
    json(
      messageFixture(n, {author: summaryOf(owner), body: (body as {body: string}).body}),
      {status: 201}
    );
}

let queryClient: QueryClient;

beforeEach(() => {
  vi.mocked(toast).mockClear();
  queryClient = createQueryClient({maxRetries: 0});
  queryClient.setQueryData<MessagesData>(chatKeys.messages(id), {
    pages: [messagesPageFixture([messageFixture(1)])],
    pageParams: [null]
  });
  queryClient.setQueryData<ConversationsData>(chatKeys.list(), {
    pages: [conversationsPageFixture([groupChatFixture(), directFixture()])],
    pageParams: [null]
  });
});

const outbox = () => queryClient.getQueryData<OutboxEntry[]>(chatKeys.outbox(id)) ?? [];
const messageIds = () =>
  messagesInOrder(queryClient.getQueryData<MessagesData>(chatKeys.messages(id))).map(m => m.id);
const listed = () =>
  listedConversations(queryClient.getQueryData<ConversationsData>(chatKeys.list()));

/** Resolves when `release` is called: an answer still on its way. */
function held() {
  let release: () => void = () => {};
  const until = new Promise<void>(resolve => {
    release = resolve;
  });
  return {until, release};
}

describe('sendMessage', () => {
  it('shows the message at once, then puts the server’s in its place', async () => {
    const answer = held();
    const api = mockApi({
      routes: {
        [SEND]: async request => {
          await answer.until;
          return sent(2)(request);
        }
      }
    });

    const sending = sendMessage(queryClient, id, 'Lunch?');
    expect(outbox()).toEqual([
      expect.objectContaining({
        body: 'Lunch?',
        status: 'sending',
        id: expect.stringMatching(/^outbox:/)
      })
    ]);
    expect(messageIds()).toEqual([messageId(1)]);

    answer.release();
    await sending;

    expect(outbox()).toEqual([]);
    expect(messageIds()).toEqual([messageId(1), messageId(2)]);
    const [request] = api.calls(SEND);
    expect(request?.body).toEqual({body: 'Lunch?'});
    expect(request?.headers.get(IDEMPOTENCY_KEY_HEADER)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('sends a conversation’s messages one after another, in the order written', async () => {
    const first = held();
    const bodies: string[] = [];
    let n = 1;
    mockApi({
      routes: {
        [SEND]: async request => {
          bodies.push((request.body as {body: string}).body);
          if (bodies.length === 1) await first.until;
          return sent(++n)(request);
        }
      }
    });

    const one = sendMessage(queryClient, id, 'One');
    const two = sendMessage(queryClient, id, 'Two');
    await vi.waitFor(() => expect(bodies).toEqual(['One']));
    first.release();
    await Promise.all([one, two]);

    expect(bodies).toEqual(['One', 'Two']);
    expect(messageIds()).toEqual([messageId(1), messageId(2), messageId(3)]);
  });

  it('doesn’t add a message an event has added already', async () => {
    mockApi({
      routes: {
        [SEND]: request => {
          addMessage(queryClient, messageFixture(2, {author: summaryOf(owner)}));
          return sent(2)(request);
        }
      }
    });

    await sendMessage(queryClient, id, 'Hello');

    expect(messageIds()).toEqual([messageId(1), messageId(2)]);
  });

  it('makes it the conversation’s last message, first in the list, with nothing unread', async () => {
    const counts = vi.spyOn(queryClient, 'invalidateQueries');
    mockApi({routes: {[SEND]: sent(2)}});

    await sendMessage(queryClient, id, 'Hello **there**');

    const [first] = listed();
    expect(first).toMatchObject({
      id,
      unreadCount: 0,
      lastReadMessageId: messageId(2),
      lastActivityAt: messageFixture(2).createdAt,
      lastMessage: {id: messageId(2), excerpt: 'Hello there'}
    });
    // It was read already: the badge can't have changed.
    expect(counts).not.toHaveBeenCalledWith({queryKey: notificationKeys.unreadCounts()});
  });

  it('has the badge checked when the conversation had unread messages', async () => {
    queryClient.setQueryData<ConversationsData>(chatKeys.list(), {
      pages: [conversationsPageFixture([directFixture(1, {unreadCount: 2})])],
      pageParams: [null]
    });
    const counts = vi.spyOn(queryClient, 'invalidateQueries');
    mockApi({routes: {[SEND]: sent(2)}});

    await sendMessage(queryClient, id, 'Sorry, only just seen this');

    expect(counts).toHaveBeenCalledWith({queryKey: notificationKeys.unreadCounts()});
  });

  it('keeps a message that wasn’t sent, and says why', async () => {
    mockApi({
      routes: {[SEND]: () => problem(429, 'rate_limited', {}, {'Retry-After': '30'})}
    });

    await sendMessage(queryClient, id, 'Spam');

    expect(outbox()).toEqual([expect.objectContaining({body: 'Spam', status: 'failed'})]);
    expect(messageIds()).toEqual([messageId(1)]);
    expect(toast).toHaveBeenCalledWith(
      'negative',
      'Your message wasn’t sent. You’re sending messages quickly. Try again in 30 seconds.'
    );
  });

  it('sends its attachments with it, in order, with descriptions for images only', async () => {
    const answer = held();
    const api = mockApi({
      routes: {
        [SEND]: async request => {
          await answer.until;
          return sent(2)(request);
        }
      }
    });
    const photo = imageFixture(1, {altText: 'The new office'});
    const agenda = fileFixture(2);

    const sending = sendMessage(queryClient, id, '', [photo, agenda]);
    // On its way, it shows them.
    expect(outbox()).toEqual([
      expect.objectContaining({body: '', attachments: [photo, agenda], status: 'sending'})
    ]);
    answer.release();
    await sending;

    expect(api.calls(SEND)[0]?.body).toEqual({
      body: '',
      attachments: [{id: mediaId(1), altText: 'The new office'}, {id: mediaId(2)}]
    });
    expect(outbox()).toEqual([]);
  });

  it('says which file the server refused, in its words, and keeps them to try again', async () => {
    const api = mockApi({
      routes: {
        [SEND]: () =>
          problem(422, 'validation_failed', {
            errors: [{field: 'attachments[1].id', message: 'This upload isn’t available.'}]
          })
      }
    });

    await sendMessage(queryClient, id, 'Look', [imageFixture(1), fileFixture(2)]);

    expect(toast).toHaveBeenCalledWith(
      'negative',
      'Your message wasn’t sent. report-2.pdf couldn’t be attached. This upload isn’t available.'
    );
    expect(sendRefusal(problemError('attachments', 'Attach at most 10.'), [])).toBe(
      'Attach at most 10.'
    );
    expect(
      sendRefusal(problemError('attachments[0].altText', 'Keep it on one line.'), [
        imageFixture(1)
      ])
    ).toBe('photo-1.jpg couldn’t be attached. Keep it on one line.');
    const [failed] = outbox();
    api.on(SEND, sent(2));
    await retryMessage(queryClient, id, failed?.id ?? '');
    expect(api.calls(SEND)[1]?.body).toEqual({
      body: 'Look',
      attachments: [{id: mediaId(1), altText: ''}, {id: mediaId(2)}]
    });
  });

  it('explains other refusals', async () => {
    const api = mockApi({routes: {[SEND]: () => problem(403, 'forbidden')}});
    await sendMessage(queryClient, id, 'Hello?');
    api.on(SEND, () => problem(404, 'not_found'));
    await sendMessage(queryClient, id, 'Anyone?');
    api.on(SEND, () => {
      throw new TypeError('Failed to fetch');
    });
    await sendMessage(queryClient, id, 'Hello?');

    expect(vi.mocked(toast).mock.calls).toEqual([
      ['negative', 'Your message wasn’t sent. You can’t send messages in this conversation.'],
      ['negative', 'Your message wasn’t sent. This conversation isn’t available any more.'],
      [
        'negative',
        'Your message wasn’t sent. Beacon couldn’t be reached. Check your connection and try again.'
      ]
    ]);
  });
});

describe('retryMessage', () => {
  it('sends it again with the same key', async () => {
    const api = mockApi({routes: {[SEND]: () => problem(503, 'busy')}});
    await sendMessage(queryClient, id, 'Again');
    const [failed] = outbox();
    api.on(SEND, sent(2));

    const retrying = retryMessage(queryClient, id, failed?.id ?? '');
    expect(outbox()).toEqual([expect.objectContaining({status: 'sending'})]);
    await retrying;

    const [first, second] = api.calls(SEND);
    expect(second?.headers.get(IDEMPOTENCY_KEY_HEADER)).toBe(
      first?.headers.get(IDEMPOTENCY_KEY_HEADER)
    );
    expect(outbox()).toEqual([]);
    expect(messageIds()).toEqual([messageId(1), messageId(2)]);
  });

  it('takes a new key, once, if the server says the key went with another message', async () => {
    const api = mockApi();
    api.on(SEND, request =>
      api.calls(SEND).length === 1
        ? problem(422, 'validation_failed', {
            errors: [{field: IDEMPOTENCY_KEY_HEADER, message: 'Used for another message.'}]
          })
        : sent(2)(request)
    );

    await sendMessage(queryClient, id, 'Hi');

    const [first, second] = api.calls(SEND);
    expect(second?.headers.get(IDEMPOTENCY_KEY_HEADER)).not.toBe(
      first?.headers.get(IDEMPOTENCY_KEY_HEADER)
    );
    expect(messageIds()).toEqual([messageId(1), messageId(2)]);
  });

  it('sends a reply again with the same key, text, attachments and the message it answers', async () => {
    const api = mockApi({routes: {[SEND]: () => problem(503, 'busy')}});
    const quote = {
      state: 'visible' as const,
      id: messageId(1),
      author: messageFixture(1).author,
      excerpt: 'Message number 1',
      attachmentCount: 0
    };
    await sendMessage(queryClient, id, 'Sure', [fileFixture(3)], {replyTo: quote});
    const [failed] = outbox();
    expect(failed?.replyTo).toEqual(quote);
    api.on(SEND, sent(2));

    await retryMessage(queryClient, id, failed?.id ?? '');

    const [first, second] = api.calls(SEND);
    const request = {body: 'Sure', attachments: [{id: mediaId(3)}], replyToId: messageId(1)};
    expect(first?.body).toEqual(request);
    expect(second?.body).toEqual(request);
    expect(second?.headers.get(IDEMPOTENCY_KEY_HEADER)).toBe(
      first?.headers.get(IDEMPOTENCY_KEY_HEADER)
    );
  });

  it('drops the quote of a message deleted before the reply went, so Try again sends the text', async () => {
    const api = mockApi({
      routes: {
        [SEND]: () =>
          problem(422, 'validation_failed', {
            errors: [{field: 'replyToId', message: 'This message was deleted.'}]
          })
      }
    });
    const quote = {
      state: 'visible' as const,
      id: messageId(1),
      author: messageFixture(1).author,
      excerpt: null,
      attachmentCount: 1
    };

    await sendMessage(queryClient, id, 'Sure', [], {replyTo: quote});

    expect(toast).toHaveBeenCalledWith(
      'negative',
      'Your message wasn’t sent. The message you were replying to was deleted. Try again to send it without the quote.'
    );
    const [failed] = outbox();
    expect(failed).toMatchObject({status: 'failed', body: 'Sure'});
    expect(failed?.replyTo ?? null).toBeNull();

    api.on(SEND, sent(2));
    await retryMessage(queryClient, id, failed?.id ?? '');

    const [first, second] = api.calls(SEND);
    expect(first?.body).toEqual({body: 'Sure', replyToId: messageId(1)});
    expect(second?.body).toEqual({body: 'Sure'});
    expect(outbox()).toEqual([]);
    expect(messageIds()).toEqual([messageId(1), messageId(2)]);
  });

  it('does nothing for a message that isn’t failed', async () => {
    const api = mockApi({routes: {[SEND]: sent(2)}});
    await retryMessage(queryClient, id, 'outbox:unknown');
    expect(api.calls(SEND)).toEqual([]);
  });
});

describe('discardMessage', () => {
  it('takes a failed message out, deleting its uploads, and leaves the rest', async () => {
    const api = mockApi({
      routes: {[SEND]: () => problem(503, 'busy'), [DELETE_UPLOAD]: () => noContent()}
    });
    await sendMessage(queryClient, id, 'First', [imageFixture(1), fileFixture(2)]);
    await sendMessage(queryClient, id, 'Second');
    const [first, second] = outbox();

    discardMessage(queryClient, id, first?.id ?? '');

    expect(outbox()).toEqual([second]);
    await vi.waitFor(() =>
      expect(api.calls(DELETE_UPLOAD).map(call => call.params.id)).toEqual([
        mediaId(1),
        mediaId(2)
      ])
    );
    expect(messageIds()).toEqual([messageId(1)]);
  });

  it('takes out a reply that wasn’t sent, its quote with it', async () => {
    mockApi({routes: {[SEND]: () => problem(503, 'busy')}});
    const quote = {
      state: 'visible' as const,
      id: messageId(1),
      author: messageFixture(1).author,
      excerpt: 'Message number 1',
      attachmentCount: 0
    };
    await sendMessage(queryClient, id, 'Sure', [], {replyTo: quote});
    const [failed] = outbox();

    expect(discardMessage(queryClient, id, failed?.id ?? '')).toBe(true);

    expect(outbox()).toEqual([]);
  });

  it('leaves a message on its way alone', async () => {
    const answer = held();
    mockApi({
      routes: {
        [SEND]: async request => {
          await answer.until;
          return sent(2)(request);
        }
      }
    });
    const sending = sendMessage(queryClient, id, 'Wait');
    const [entry] = outbox();

    discardMessage(queryClient, id, entry?.id ?? '');

    expect(outbox()).toEqual([entry]);
    answer.release();
    await sending;
    expect(messageIds()).toEqual([messageId(1), messageId(2)]);
  });
});
