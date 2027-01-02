import type { AttachmentInput, ConversationMessage } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { ada, file, me, message, messageId, photo } from '../../test/chatFixtures';
import { createApiClient, type ApiError, type ApiResult } from '../api';
import { apiErrorMessage } from '../messages';
import { REPLY_TARGET_GONE_REASON, chatSendFailure, createOutbox, pendingIn, sendFailedAnnouncement, type FailedMessage, type SentMessage } from './outbox';

const api = createApiClient({ baseUrl: 'https://beacon.example.com', token: 'tok', fetch: async () => ({ status: 500, headers: { get: () => null }, text: async () => '' }) });

interface Call {
  readonly conversationId: string;
  readonly body: string;
  readonly key: string;
  readonly attachments: readonly AttachmentInput[];
  readonly replyToId: string | null;
  answer(result: ApiResult<ConversationMessage>): Promise<void>;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup() {
  const calls: Call[] = [];
  let keys = 0;
  const outbox = createOutbox({
    send: (_api, conversationId, body, key, attachments, replyToId) =>
      new Promise((resolve) => {
        calls.push({
          conversationId,
          body,
          key,
          attachments,
          replyToId,
          answer: async (result) => {
            resolve(result);
            await flush();
          },
        });
      }),
    newKey: () => `key-${++keys}`,
    now: () => Date.parse('2027-01-01T12:00:00Z'),
  });
  const sent: SentMessage[] = [];
  const failed: FailedMessage[] = [];
  outbox.onSent((entry) => sent.push(entry));
  outbox.onFailed((entry) => failed.push(entry));
  return { outbox, calls, sent, failed };
}

const ok = (data: ConversationMessage): ApiResult<ConversationMessage> => ({ ok: true, data });
const fail = (error: ApiError): ApiResult<ConversationMessage> => ({ ok: false, error });
const http = (status: number, code: string | null, fieldErrors: { field: string; message: string }[] = []): ApiError =>
  ({ kind: 'http', status, code, title: null, detail: null, fieldErrors, retryAfterSeconds: null }) as ApiError;

describe('the chat outbox', () => {
  it('shows a message as sending at once, then hands over the server’s', async () => {
    const { outbox, calls, sent } = setup();
    const localId = outbox.send(api, 'k-1', 'Hello');
    expect(outbox.snapshot()).toEqual([
      { localId, conversationId: 'k-1', body: 'Hello', attachments: [], key: 'key-1', createdAt: '2027-01-01T12:00:00.000Z', status: 'sending', failure: null },
    ]);
    expect(calls.map((call) => [call.conversationId, call.body, call.key, call.attachments])).toEqual([['k-1', 'Hello', 'key-1', []]]);

    await calls[0]!.answer(ok(message(7, me)));
    expect(outbox.snapshot()).toEqual([]);
    expect(sent).toEqual([{ localId, conversationId: 'k-1', message: message(7, me) }]);
  });

  it('sends one message at a time per conversation, in the order written, and other conversations alongside', async () => {
    const { outbox, calls } = setup();
    outbox.send(api, 'k-1', 'First');
    outbox.send(api, 'k-1', 'Second');
    outbox.send(api, 'k-2', 'Elsewhere');
    expect(calls.map((call) => call.body)).toEqual(['First', 'Elsewhere']);
    await calls[0]!.answer(ok(message(1, me)));
    expect(calls.map((call) => call.body)).toEqual(['First', 'Elsewhere', 'Second']);
  });

  it('marks a failed message, and carries on with the next', async () => {
    const { outbox, calls, failed } = setup();
    const first = outbox.send(api, 'k-1', 'First');
    outbox.send(api, 'k-1', 'Second');
    await calls[0]!.answer(fail({ kind: 'network' }));
    expect(outbox.snapshot().map((entry) => [entry.body, entry.status])).toEqual([
      ['First', 'failed'],
      ['Second', 'sending'],
    ]);
    expect(failed).toHaveLength(1);
    expect(failed[0]!.entry.localId).toBe(first);
    // The app's own words for a lost connection, as everywhere else.
    const offline = apiErrorMessage({ kind: 'network' });
    expect(failed[0]!.failure).toMatchObject({ retryable: true, reason: `${offline.title}. ${offline.detail}` });
    expect(calls[1]!.body).toBe('Second');
  });

  it('tries again with the same key, so a send that did arrive isn’t made twice', async () => {
    const { outbox, calls, sent } = setup();
    const localId = outbox.send(api, 'k-1', 'Hello');
    await calls[0]!.answer(fail({ kind: 'timeout' }));
    outbox.retry(api, localId);
    expect(outbox.snapshot()[0]).toMatchObject({ status: 'sending', failure: null });
    expect(calls[1]!.key).toBe('key-1');
    await calls[1]!.answer(ok(message(3, me)));
    expect(sent.map((entry) => entry.localId)).toEqual([localId]);
    expect(outbox.snapshot()).toEqual([]);
  });

  it('tries once more with a new key when the server turns the key down', async () => {
    const { outbox, calls, sent } = setup();
    outbox.send(api, 'k-1', 'Hello');
    await calls[0]!.answer(fail(http(422, 'validation_failed', [{ field: 'Idempotency-Key', message: 'Used for another message.' }])));
    expect(calls[1]!.key).toBe('key-2');
    expect(outbox.snapshot()[0]!.key).toBe('key-2');
    await calls[1]!.answer(ok(message(4, me)));
    expect(sent).toHaveLength(1);
  });

  it('carries a message’s attachments, shows them while it goes, and sends them again with its key', async () => {
    const { outbox, calls, sent } = setup();
    const attachments = [photo('m-1', 'A cat'), file('m-2')];
    const localId = outbox.send(api, 'k-1', '', attachments);
    expect(outbox.snapshot()[0]).toMatchObject({ localId, body: '', attachments, status: 'sending' });
    expect(calls[0]).toMatchObject({ body: '', key: 'key-1', attachments: [{ id: 'm-1', altText: 'A cat' }, { id: 'm-2' }] });

    await calls[0]!.answer(fail({ kind: 'network' }));
    expect(outbox.snapshot()[0]).toMatchObject({ status: 'failed', attachments });
    outbox.retry(api, localId);
    expect(calls[1]).toMatchObject({ body: '', key: 'key-1', attachments: [{ id: 'm-1', altText: 'A cat' }, { id: 'm-2' }] });
    const delivered = message(6, me, { body: '', attachments });
    await calls[1]!.answer(ok(delivered));
    expect(sent).toEqual([{ localId, conversationId: 'k-1', message: delivered }]);
  });

  it('carries the message a reply answers, shows its quote while it goes, and sends it again with its key', async () => {
    const { outbox, calls, sent } = setup();
    const replyTo = { id: messageId(2), quote: { state: 'visible', id: messageId(2), author: ada, excerpt: 'Lunch?', attachmentCount: 0 } as const };
    const localId = outbox.send(api, 'k-1', 'Yes', [], replyTo);
    expect(outbox.snapshot()[0]).toMatchObject({ localId, body: 'Yes', replyTo, status: 'sending' });
    expect(calls[0]).toMatchObject({ body: 'Yes', key: 'key-1', replyToId: messageId(2) });
    await calls[0]!.answer(fail({ kind: 'timeout' }));
    outbox.retry(api, localId);
    expect(calls[1]).toMatchObject({ body: 'Yes', key: 'key-1', replyToId: messageId(2) });
    await calls[1]!.answer(fail(http(422, 'validation_failed', [{ field: 'Idempotency-Key', message: 'Used for another message.' }])));
    // A new key for the same message: the reply goes with it.
    expect(calls[2]).toMatchObject({ body: 'Yes', key: 'key-2', replyToId: messageId(2) });
    await calls[2]!.answer(ok(message(8, me, { body: 'Yes' })));
    expect(sent.map((entry) => entry.localId)).toEqual([localId]);
  });

  it('drops the quote of a message deleted as the reply went, says so, and sends it without the quote on Try again', async () => {
    const { outbox, calls, failed, sent } = setup();
    const replyTo = { id: messageId(2), quote: { state: 'visible', id: messageId(2), author: ada, excerpt: 'Lunch?', attachmentCount: 0 } as const };
    const localId = outbox.send(api, 'k-1', 'Yes', [], replyTo);
    await calls[0]!.answer(fail(http(422, 'validation_failed', [{ field: 'replyToId', message: 'The message you’re replying to isn’t available.' }])));
    const entry = outbox.snapshot()[0]!;
    expect(entry).toMatchObject({ localId, body: 'Yes', status: 'failed', failure: { reason: REPLY_TARGET_GONE_REASON, retryable: false } });
    expect(entry).not.toHaveProperty('replyTo');
    expect(failed[0]!.entry).not.toHaveProperty('replyTo');
    expect(sendFailedAnnouncement(failed[0]!.failure)).toBe(
      'Your message wasn’t sent. The message you were replying to was deleted. Try again to send yours without the quote.',
    );
    outbox.retry(api, localId);
    expect(calls[1]).toMatchObject({ body: 'Yes', key: 'key-1', replyToId: null });
    await calls[1]!.answer(ok(message(8, me, { body: 'Yes' })));
    expect(sent.map((item) => item.localId)).toEqual([localId]);
  });

  it('keeps the quote when the server turned the reply down for something else', async () => {
    const { outbox, calls } = setup();
    const replyTo = { id: messageId(2), quote: { state: 'visible', id: messageId(2), author: ada, excerpt: 'Lunch?', attachmentCount: 0 } as const };
    outbox.send(api, 'k-1', 'Yes', [], replyTo);
    await calls[0]!.answer(fail(http(422, 'validation_failed', [{ field: 'body', message: 'Too many mentions.' }, { field: 'replyToId', message: 'Gone.' }])));
    expect(outbox.snapshot()[0]).toMatchObject({ replyTo, failure: { reason: 'Too many mentions.' } });
  });

  it('sends no reply with a message that answers nothing', () => {
    const { outbox, calls } = setup();
    outbox.send(api, 'k-1', 'Hello');
    expect(calls[0]!.replyToId).toBeNull();
    expect(outbox.snapshot()[0]).not.toHaveProperty('replyTo');
  });

  it('sends the same attachments with a new key when the server turns the key down', async () => {
    const { outbox, calls } = setup();
    outbox.send(api, 'k-1', 'Look', [photo('m-1')]);
    await calls[0]!.answer(fail(http(422, 'validation_failed', [{ field: 'Idempotency-Key', message: 'Used for another message.' }])));
    expect(calls[1]).toMatchObject({ key: 'key-2', attachments: [{ id: 'm-1', altText: '' }] });
  });

  it('deletes a failed message, but not one on its way', async () => {
    const { outbox, calls } = setup();
    const localId = outbox.send(api, 'k-1', 'Hello');
    expect(outbox.discard(localId)).toBeNull();
    expect(outbox.snapshot()).toHaveLength(1);
    await calls[0]!.answer(fail({ kind: 'network' }));
    outbox.discard(localId);
    expect(outbox.snapshot()).toEqual([]);
  });

  it('gives back the message it deletes, so its uploads can go too', async () => {
    const { outbox, calls } = setup();
    const localId = outbox.send(api, 'k-1', '', [photo('m-1')]);
    await calls[0]!.answer(fail(http(404, 'not_found')));
    expect(outbox.discard(localId)).toMatchObject({ localId, attachments: [photo('m-1')] });
    expect(outbox.discard(localId)).toBeNull();
  });

  it('forgets everything on signing out, and ignores answers that come after', async () => {
    const { outbox, calls, sent } = setup();
    outbox.send(api, 'k-1', 'Hello');
    outbox.send(api, 'k-1', 'Again');
    outbox.clear();
    expect(outbox.snapshot()).toEqual([]);
    await calls[0]!.answer(ok(message(5, me)));
    expect(sent).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it('lists a conversation’s messages', () => {
    const { outbox } = setup();
    outbox.send(api, 'k-1', 'One');
    outbox.send(api, 'k-2', 'Two');
    expect(pendingIn(outbox.snapshot(), 'k-2').map((entry) => entry.body)).toEqual(['Two']);
  });
});

describe('chatSendFailure', () => {
  it('lets the reader try again when the message may not have arrived, or the server was busy', () => {
    for (const error of [{ kind: 'network' } as const, { kind: 'timeout' } as const, http(503, null), http(429, 'rate_limited')]) {
      expect(chatSendFailure(error).retryable).toBe(true);
    }
    const quickly = { ...http(429, 'rate_limited'), retryAfterSeconds: 20 } as ApiError;
    expect(sendFailedAnnouncement(chatSendFailure(quickly))).toBe('Your message wasn’t sent. You’re sending messages quickly. Try again in 20 seconds.');
  });

  it('gives the server’s reason for a message it turned down', () => {
    expect(chatSendFailure(http(422, 'validation_failed', [{ field: 'body', message: 'A message can have at most 50 mentions.' }]))).toMatchObject({
      retryable: false,
      reason: 'A message can have at most 50 mentions.',
    });
  });

  it('gives the server’s reason for attachments it turned down', () => {
    const unavailable = 'This upload isn\'t available: it may be on another post or deleted. Upload the file again.';
    expect(chatSendFailure(http(422, 'validation_failed', [{ field: 'attachments[1].id', message: unavailable }]))).toMatchObject({ retryable: false, reason: unavailable });
    expect(chatSendFailure(http(422, 'validation_failed', [{ field: 'attachments', message: 'At most 10 attachments.' }]))).toMatchObject({ reason: 'At most 10 attachments.' });
    // The body's problem comes first.
    expect(
      chatSendFailure(http(422, 'validation_failed', [{ field: 'attachments[0].altText', message: 'Too long.' }, { field: 'body', message: 'Too many mentions.' }])).reason,
    ).toBe('Too many mentions.');
  });

  it('says the message a reply answers was deleted, and that Try again sends it without the quote', () => {
    const gone = 'The message you’re replying to isn’t available.';
    expect(chatSendFailure(http(422, 'validation_failed', [{ field: 'replyToId', message: gone }]))).toMatchObject({
      retryable: false,
      reason: 'The message you were replying to was deleted. Try again to send yours without the quote.',
      dropsReply: true,
    });
    expect(chatSendFailure(http(422, 'validation_failed', [{ field: 'body', message: 'Too long.' }])).dropsReply).toBeUndefined();
  });

  it('says when the reader may no longer send, or isn’t in the conversation', () => {
    expect(chatSendFailure(http(403, 'forbidden'))).toMatchObject({ retryable: false, forbidden: true, reason: 'You can’t send messages in this conversation.' });
    expect(chatSendFailure(http(404, 'not_found'))).toMatchObject({ retryable: false, forbidden: false, reason: 'This conversation isn’t available any more.' });
  });
});
