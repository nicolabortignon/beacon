import { describe, expect, it } from 'vitest';
import { backoffDelay } from './backoff';
import { realtimeUrl } from './client';
import { EPHEMERAL_EVENT_TYPES, isKnownType, parseEnvelope, REALTIME_EVENT_TYPES } from './events';

describe('parseEnvelope', () => {
  const frame = (value: unknown) => JSON.stringify(value);

  it('reads well-formed messages, whatever their type', () => {
    const message = { id: 'c', type: 'post.created', data: { postId: 'p' }, at: '2027-01-01T00:00:00Z' };

    expect(parseEnvelope(frame(message))).toEqual(message);
    expect(parseEnvelope(frame({ ...message, type: 'from.the.future' }))?.type).toBe('from.the.future');
  });

  it('refuses anything else', () => {
    const good = { id: 'c', type: 't', data: {}, at: 'now' };

    for (const bad of [
      'not json',
      frame(null),
      frame([good]),
      frame({ ...good, id: '' }),
      frame({ ...good, id: 7 }),
      frame({ ...good, type: undefined }),
      frame({ ...good, data: null }),
      frame({ ...good, data: [] }),
      frame({ ...good, at: undefined }),
    ]) {
      expect(parseEnvelope(bad), bad).toBeNull();
    }
    expect(parseEnvelope(new Uint8Array([1]))).toBeNull();
  });

  it('knows every event type and the socket messages', () => {
    for (const type of [...REALTIME_EVENT_TYPES, 'resync', 'ready', 'heartbeat']) {
      expect(isKnownType(type), type).toBe(true);
    }
    expect(isKnownType('chat.message')).toBe(false);
  });

  it('knows the chat events, which carry their conversation', () => {
    for (const type of ['message.created', 'conversation.updated', 'conversation.membership.changed']) {
      expect(isKnownType(type), type).toBe(true);
    }
    const frame = JSON.stringify({
      id: 'c',
      type: 'message.created',
      data: { conversationId: 'k', message: { id: 'm', conversationId: 'k', body: 'Hi' } },
      at: '2027-01-01T00:00:00Z',
    });
    expect(parseEnvelope(frame)?.data.conversationId).toBe('k');
  });

  it('knows the read marker and receipt events, which are stored and move the cursor', () => {
    for (const type of ['conversation.read', 'receipt.changed']) {
      expect(isKnownType(type), type).toBe(true);
      expect((EPHEMERAL_EVENT_TYPES as readonly string[]).includes(type), type).toBe(false);
    }
    const frame = JSON.stringify({
      id: 'c2',
      type: 'receipt.changed',
      data: { conversationId: 'k', receipt: { messageId: 'm', seenCount: 2, audienceCount: 3 } },
      at: '2027-01-01T00:00:00Z',
    });
    expect(parseEnvelope(frame)?.data.receipt).toEqual({ messageId: 'm', seenCount: 2, audienceCount: 3 });
  });
});

describe('realtimeUrl', () => {
  it('turns the server origin into the stream URL, with the cursor encoded', () => {
    expect(realtimeUrl('https://beacon.example.com', null)).toBe('wss://beacon.example.com/api/v1/realtime');
    expect(realtimeUrl('http://localhost:5173/', 'a+b/c')).toBe('ws://localhost:5173/api/v1/realtime?cursor=a%2Bb%2Fc');
    expect(realtimeUrl('https://example.com/beacon/', null)).toBe('wss://example.com/beacon/api/v1/realtime');
  });
});

describe('backoffDelay', () => {
  it('picks a random time up to a ceiling that doubles to the cap', () => {
    const ceilings = [0, 1, 2, 3, 4, 5, 6, 40].map(attempt => backoffDelay(attempt, {}, () => 0.999_999));

    expect(ceilings).toEqual([999, 1_999, 3_999, 7_999, 15_999, 29_999, 29_999, 29_999]);
    expect(backoffDelay(3, {}, () => 0)).toBe(0);
    expect(backoffDelay(1, { initialMs: 100, maxMs: 150 }, () => 0.5)).toBe(75);
  });
});
