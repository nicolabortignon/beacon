// The chat routing against a real @beacon/realtime client over a fake socket: each chat event's
// effect on the conversations store, an open conversation's signals, the badge's counts and the
// network. Timers are fake, and spreading waits nothing (random() is 0).

import type { Conversation } from '@beacon/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ada, directConversation, groupConversation, me, message, messageId, withLastMessage } from '../../test/chatFixtures';
import { fakeRealtimeClient } from '../../test/fakeRealtime';
import { createApiClient, type ApiFetch } from '../api';
import { createNotificationsStore } from '../notifications';
import { createConversationsStore } from './conversations';
import { routeChatEvents } from './routing';
import { createChatSignals, createOpenConversations, type ChatSignal } from './signals';

const ORIGIN = 'https://beacon.example.com';

interface Request {
  readonly path: string;
  answer(status: number, body: unknown): Promise<void>;
}

function setup({ list = [directConversation({ unreadCount: 0 }), groupConversation()] as Conversation[] } = {}) {
  const requests: Request[] = [];
  const fetch: ApiFetch = (url) =>
    new Promise((resolve) => {
      requests.push({
        path: url.slice(ORIGIN.length),
        answer: async (status, body) => {
          resolve({ status, headers: { get: () => null }, text: async () => JSON.stringify(body) });
          await vi.advanceTimersByTimeAsync(0);
        },
      });
    });
  const api = createApiClient({ baseUrl: ORIGIN, token: 'tok', fetch });
  const { client, socket } = fakeRealtimeClient();
  const store = createConversationsStore();
  store.dispatch({ type: 'start', request: 'search', requestId: 1 });
  store.dispatch({ type: 'page', requestId: 1, page: { items: list, nextCursor: null } });
  const counts = createNotificationsStore();
  counts.setCounts({ notifications: 0, chat: 1 });
  const signals = createChatSignals();
  const received: ChatSignal[] = [];
  signals.subscribe((signal) => received.push(signal));
  const open = createOpenConversations();
  const stop = routeChatEvents(client, { api, readerId: me.id, store, counts, signals, open, random: () => 0 });
  const waits = () => vi.advanceTimersByTimeAsync(0);
  return { socket, store, counts, received, open, requests, stop, waits };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('message.created', () => {
  it('hands the message to an open conversation and moves its row to the top', () => {
    const { socket, store, received } = setup();
    const sent = message(5, ada, { conversationId: 'k-2' });
    socket().send('message.created', { conversationId: 'k-2', message: sent });
    expect(received).toEqual([{ type: 'message', message: sent }]);
    expect(store.snapshot().items[0]).toMatchObject({ id: 'k-2', lastMessage: { id: sent.id } });
  });

  it('counts someone else’s message off screen: one more conversation with unread messages, without asking', async () => {
    const { socket, store, counts, requests, waits } = setup();
    socket().send('message.created', { conversationId: 'k-1', message: message(5, ada) });
    await waits();
    expect(store.find('k-1')!.unreadCount).toBe(1);
    expect(counts.counts()).toEqual({ notifications: 0, chat: 2 });
    // It had unread messages already: still one conversation.
    socket().send('message.created', { conversationId: 'k-1', message: message(6, ada) });
    await waits();
    expect(store.find('k-1')!.unreadCount).toBe(2);
    expect(counts.counts()!.chat).toBe(2);
    expect(requests).toEqual([]);
  });

  it('counts nothing for a conversation on screen, which marks it read itself', async () => {
    const { socket, store, counts, open, requests, waits } = setup();
    open.hold('k-1');
    socket().send('message.created', { conversationId: 'k-1', message: message(5, ada) });
    await waits();
    expect(store.find('k-1')!.unreadCount).toBe(0);
    expect(counts.counts()!.chat).toBe(1);
    expect(requests).toEqual([]);
  });

  it('fetches a conversation the list doesn’t know, and the counts', async () => {
    const { socket, store, counts, requests, waits } = setup();
    const unknown = message(5, ada, { conversationId: 'k-9' });
    socket().send('message.created', { conversationId: 'k-9', message: unknown });
    await waits();
    expect(requests.map((request) => request.path).sort()).toEqual(['/api/v1/conversations/k-9', '/api/v1/me/unread-counts']);
    const fetched = groupConversation({ id: 'k-9', lastMessage: { id: unknown.id, author: ada, excerpt: 'Hi', createdAt: unknown.createdAt, deletedAt: null, removedByModerator: false }, lastActivityAt: unknown.createdAt, unreadCount: 1 });
    await requests.find((request) => request.path.endsWith('k-9'))!.answer(200, fetched);
    await requests.find((request) => request.path.endsWith('unread-counts'))!.answer(200, { notifications: 0, chat: 2 });
    expect(store.snapshot().items[0]).toEqual(fetched);
    expect(counts.counts()!.chat).toBe(2);
  });

  it('marks the conversation read for the reader’s own message from another device, fetching the counts if it had unread', async () => {
    const { socket, store, requests, waits } = setup({ list: [directConversation({ unreadCount: 3 })] });
    socket().send('message.created', { conversationId: 'k-1', message: message(5, me) });
    await waits();
    expect(store.find('k-1')).toMatchObject({ unreadCount: 0, lastReadMessageId: messageId(5) });
    expect(requests.map((request) => request.path)).toEqual(['/api/v1/me/unread-counts']);
  });
});

describe('message.updated', () => {
  const removal = { deletedAt: '2027-01-01T11:00:00Z', removedByModerator: true };

  it('hands a removed message to an open conversation as a tombstone, and blanks the list’s preview', async () => {
    const { socket, store, counts, received, requests, waits } = setup({ list: [withLastMessage(directConversation(), message(5), 1), groupConversation()] });
    socket().send('message.updated', { conversationId: 'k-1', message: message(5, ada, { body: '', ...removal }) });
    await waits();
    expect(received).toEqual([{ type: 'removal', conversationId: 'k-1', messageId: messageId(5), removal }]);
    expect(store.find('k-1')).toMatchObject({ unreadCount: 1, lastMessage: { id: messageId(5), excerpt: null } });
    expect(store.snapshot().items.map((item) => item.id)).toEqual(['k-1', 'k-2']);
    // The server still counts it: nothing to ask.
    expect(counts.counts()).toEqual({ notifications: 0, chat: 1 });
    expect(requests).toEqual([]);
  });

  it('ignores a change that isn’t a removal', () => {
    const { socket, store, received } = setup();
    const before = store.snapshot();
    socket().send('message.updated', { conversationId: 'k-1', message: message(5, ada, { body: 'Edited' }) });
    expect(received).toEqual([]);
    expect(store.snapshot()).toBe(before);
  });
});

describe('conversation.updated', () => {
  it('fetches a conversation the list has or that’s open, for both', async () => {
    const { socket, store, received, requests, waits } = setup();
    socket().send('conversation.updated', { conversationId: 'k-2' });
    socket().send('conversation.updated', { conversationId: 'k-2' });
    socket().send('conversation.updated', { conversationId: 'k-8' });
    await waits();
    expect(requests.map((request) => request.path)).toEqual(['/api/v1/conversations/k-2']);
    const renamed = groupConversation({ name: 'Design' });
    await requests[0]!.answer(200, renamed);
    expect(store.find('k-2')).toEqual(renamed);
    expect(received).toEqual([{ type: 'conversation', conversation: renamed }]);
  });

  it('removes one that’s gone', async () => {
    const { socket, store, received, requests, waits } = setup();
    socket().send('conversation.updated', { conversationId: 'k-2' });
    await waits();
    await requests[0]!.answer(404, { code: 'not_found', title: 'Not found', status: 404 });
    expect(store.find('k-2')).toBeUndefined();
    expect(received).toEqual([{ type: 'removed', conversationId: 'k-2' }]);
  });
});

describe('conversation.membership.changed', () => {
  it('drops a conversation the reader left, telling an open screen and fetching the counts when it had unread', async () => {
    const { socket, store, received, requests, waits } = setup({ list: [groupConversation({ unreadCount: 2 })] });
    socket().send('conversation.membership.changed', { conversationId: 'k-2', role: null });
    await waits();
    expect(store.find('k-2')).toBeUndefined();
    expect(received).toEqual([{ type: 'removed', conversationId: 'k-2' }]);
    expect(requests.map((request) => request.path)).toEqual(['/api/v1/me/unread-counts']);
  });

  it('fetches a conversation the reader joined or whose role changed', async () => {
    const { socket, store, requests, waits } = setup();
    socket().send('conversation.membership.changed', { conversationId: 'k-3', role: 'member' });
    await waits();
    const joined = groupConversation({ id: 'k-3', lastActivityAt: '2027-01-01T11:00:00Z' });
    await requests[0]!.answer(200, joined);
    expect(store.snapshot().items[0]).toEqual(joined);
  });
});

describe('resync and stopping', () => {
  it('has the list and an open conversation look again', () => {
    const { socket, store, received } = setup();
    const invalidated = vi.fn();
    store.onInvalidate(invalidated);
    socket().send('resync', {});
    expect(invalidated).toHaveBeenCalledTimes(1);
    expect(received).toEqual([{ type: 'resync' }]);
  });

  it('stops listening and calls off its waits', async () => {
    const { socket, received, requests, stop, waits } = setup();
    socket().send('conversation.updated', { conversationId: 'k-2' });
    stop();
    socket().send('message.created', { conversationId: 'k-1', message: message(5, ada) });
    await waits();
    expect(received).toEqual([]);
    expect(requests).toEqual([]);
  });
});
