// The chat routing against a real @beacon/realtime client over a fake socket: each chat event's
// effect on the conversations store, an open conversation's signals, the badge's counts and the
// network. Timers are fake, and spreading waits nothing (random() is 0).

import type { Conversation, ConversationMessage } from '@beacon/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ada, directConversation, file, groupConversation, me, message, messageId, photo, withLastMessage } from '../../test/chatFixtures';
import { fakeRealtimeClient } from '../../test/fakeRealtime';
import { createApiClient, type ApiFetch } from '../api';
import { createNotificationsStore } from '../notifications';
import { createConversationsStore } from './conversations';
import { routeChatEvents } from './routing';
import { createChatSignals, createOpenConversations, type ChatSignal } from './signals';
import { createTypingStore } from './typing';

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
  const typing = createTypingStore();
  const stop = routeChatEvents(client, { api, readerId: me.id, store, counts, signals, open, typing, random: () => 0 });
  const waits = () => vi.advanceTimersByTimeAsync(0);
  return { client, socket, store, counts, received, open, typing, requests, stop, waits };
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

  it('reads a message from a server without replies, reactions or edits as none of those', () => {
    const { socket, received } = setup();
    const { replyTo: _replyTo, reactions: _reactions, editedAt: _editedAt, ...older } = message(5, ada);
    socket().send('message.created', { conversationId: 'k-1', message: older as unknown as ConversationMessage });
    expect(received).toEqual([{ type: 'message', message: message(5, ada) }]);
  });

  it('reads the message as REST does: a malformed attachment is dropped, the message and its text kept', () => {
    const { socket, store, received } = setup();
    const sent = message(5, ada, { conversationId: 'k-2', body: 'Look', attachments: [photo('m-1', 'A cat'), file('m-3')] });
    // The second has no description and the third no urls: either would break the thread's rendering.
    const live = { ...sent, attachments: [photo('m-1', 'A cat'), { ...photo('m-2'), altText: undefined }, { ...file('m-4'), urls: null }, file('m-3')] };
    socket().send('message.created', { conversationId: 'k-2', message: live as never });
    const read = { ...sent, attachments: [photo('m-1', 'A cat'), file('m-3')] };
    expect(received).toEqual([{ type: 'message', message: read }]);
    expect(store.snapshot().items[0]).toMatchObject({ id: 'k-2', lastMessage: { id: sent.id, excerpt: 'Look', attachmentCount: 2 } });
  });

  it('ignores a message it can’t read at all, as a page of them would', async () => {
    const { socket, store, counts, received, requests, waits } = setup();
    const before = store.snapshot();
    socket().send('message.created', { conversationId: 'k-1', message: { ...message(5, ada), body: 3 } as never });
    socket().send('message.created', { conversationId: 'k-1', message: null as never });
    await waits();
    expect(received).toEqual([]);
    expect(store.snapshot()).toBe(before);
    expect(counts.counts()!.chat).toBe(1);
    expect(requests).toEqual([]);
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
    const fetched = groupConversation({ id: 'k-9', lastMessage: { id: unknown.id, author: ada, excerpt: 'Hi', attachmentCount: 0, createdAt: unknown.createdAt, deletedAt: null, removedByModerator: false }, lastActivityAt: unknown.createdAt, unreadCount: 1 });
    await requests.find((request) => request.path.endsWith('k-9'))!.answer(200, fetched);
    await requests.find((request) => request.path.endsWith('unread-counts'))!.answer(200, { notifications: 0, chat: 2 });
    expect(store.snapshot().items[0]).toEqual(fetched);
    expect(counts.counts()!.chat).toBe(2);
  });

  it('doesn’t count a message deleted by the time it came: it comes as its tombstone', async () => {
    const { socket, store, counts, received, requests, waits } = setup();
    // A replayed event brings the message as it is now.
    const tombstone = message(5, ada, { body: '', deletedAt: '2027-01-01T11:00:00Z', removedByModerator: true });
    socket().send('message.created', { conversationId: 'k-1', message: tombstone });
    await waits();
    expect(received).toEqual([{ type: 'message', message: tombstone }]);
    expect(store.find('k-1')).toMatchObject({ unreadCount: 0, lastMessage: { id: tombstone.id, excerpt: null, removedByModerator: true } });
    expect(counts.counts()!.chat).toBe(1);
    expect(requests).toEqual([]);
  });

  it('marks the conversation read for the reader’s own message from another device, fetching the counts if it had unread', async () => {
    const { socket, store, requests, waits } = setup({ list: [directConversation({ unreadCount: 3 })] });
    socket().send('message.created', { conversationId: 'k-1', message: message(5, me) });
    await waits();
    expect(store.find('k-1')).toMatchObject({ unreadCount: 0, lastReadMessageId: messageId(5) });
    expect(requests.map((request) => request.path)).toEqual(['/api/v1/me/unread-counts']);
  });
});

describe('message.deleted', () => {
  const removal = { deletedAt: '2027-01-01T11:00:00Z', removedByModerator: true };
  const deleted = (n: number, conversationId = 'k-1') => ({ conversationId, messageId: messageId(n), ...removal });

  it('hands a removed message to an open conversation as a tombstone, and the list’s preview says it was removed', async () => {
    const read = withLastMessage(directConversation({ lastReadMessageId: messageId(5) }), message(5));
    const { socket, store, counts, received, requests, waits } = setup({ list: [read, groupConversation()] });
    socket().send('message.deleted', deleted(5));
    await waits();
    expect(received).toEqual([{ type: 'removal', conversationId: 'k-1', messageId: messageId(5), removal }]);
    expect(store.find('k-1')).toMatchObject({ unreadCount: 0, lastMessage: { id: messageId(5), excerpt: null, ...removal } });
    expect(store.snapshot().items.map((item) => item.id)).toEqual(['k-1', 'k-2']);
    // The reader had read it: nothing to ask.
    expect(counts.counts()).toEqual({ notifications: 0, chat: 1 });
    expect(requests).toEqual([]);
  });

  it('fetches the conversation and the counts when the reader hadn’t read it, and takes the server’s count', async () => {
    const unread = withLastMessage(directConversation(), message(5), 1);
    const { socket, store, counts, received, requests, waits } = setup({ list: [unread, groupConversation()] });
    socket().send('message.deleted', deleted(5));
    await waits();
    expect(requests.map((request) => request.path).sort()).toEqual(['/api/v1/conversations/k-1', '/api/v1/me/unread-counts']);
    const fetched = withLastMessage(directConversation(), message(5, ada, { body: '', ...removal }), 0);
    await requests.find((request) => request.path.endsWith('k-1'))!.answer(200, { ...fetched, lastMessage: { ...fetched.lastMessage!, excerpt: null } });
    await requests.find((request) => request.path.endsWith('unread-counts'))!.answer(200, { notifications: 0, chat: 0 });
    expect(store.find('k-1')).toMatchObject({ unreadCount: 0, lastMessage: { excerpt: null, ...removal } });
    expect(counts.counts()).toEqual({ notifications: 0, chat: 0 });
    expect(received.map((signal) => signal.type)).toEqual(['removal', 'conversation']);
  });

  it('asks nothing for the reader’s own message, or one they’d read', async () => {
    const own = withLastMessage(directConversation(), message(5, me), 1);
    const read = withLastMessage(groupConversation({ lastReadMessageId: messageId(8) }), message(8, ada, { conversationId: 'k-2' }), 2);
    const { socket, store, requests, waits } = setup({ list: [own, read] });
    socket().send('message.deleted', deleted(5));
    socket().send('message.deleted', deleted(8, 'k-2'));
    await waits();
    expect(store.snapshot().items.map((item) => item.lastMessage?.deletedAt)).toEqual([removal.deletedAt, removal.deletedAt]);
    expect(requests).toEqual([]);
  });

  it('fetches only the counts for a conversation the list doesn’t have', async () => {
    const { socket, requests, waits } = setup();
    socket().send('message.deleted', deleted(5, 'k-9'));
    await waits();
    expect(requests.map((request) => request.path)).toEqual(['/api/v1/me/unread-counts']);
  });
});

describe('message.updated', () => {
  const edit = { conversationId: 'k-1', messageId: messageId(5), body: 'Lunch at **two**?', excerpt: 'Lunch at two?', editedAt: '2027-01-01T10:20:00Z' };

  it('hands the edit to an open conversation, and the list’s preview takes the new excerpt, without asking', async () => {
    const { socket, store, received, requests, waits } = setup({ list: [withLastMessage(directConversation(), message(5)), groupConversation()] });
    socket().send('message.updated', edit);
    await waits();
    expect(received).toEqual([
      { type: 'edit', conversationId: 'k-1', edit: { messageId: messageId(5), body: 'Lunch at **two**?', excerpt: 'Lunch at two?', editedAt: '2027-01-01T10:20:00Z' } },
    ]);
    expect(store.find('k-1')!.lastMessage).toMatchObject({ id: messageId(5), excerpt: 'Lunch at two?' });
    expect(store.snapshot().items.map((item) => item.id)).toEqual(['k-1', 'k-2']);
    expect(requests).toEqual([]);
  });
});

describe('reactions', () => {
  const counts = { like: 2, love: 1, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0 };

  it('hands everyone’s counts to an open conversation, without asking', async () => {
    const { socket, received, requests, waits } = setup();
    socket().send('message.reactions.changed', { conversationId: 'k-1', messageId: messageId(5), counts, total: 3 });
    await waits();
    expect(received).toEqual([{ type: 'reactions', conversationId: 'k-1', messageId: messageId(5), counts, total: 3 }]);
    expect(requests).toEqual([]);
  });

  it('hands the reader’s own reaction from another device to an open conversation', async () => {
    const { socket, received, waits } = setup();
    socket().send('message.own_reaction.changed', { conversationId: 'k-1', messageId: messageId(5), reaction: 'love' });
    socket().send('message.own_reaction.changed', { conversationId: 'k-1', messageId: messageId(5), reaction: null });
    await waits();
    expect(received).toEqual([
      { type: 'ownReaction', conversationId: 'k-1', messageId: messageId(5), reaction: 'love' },
      { type: 'ownReaction', conversationId: 'k-1', messageId: messageId(5), reaction: null },
    ]);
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
    expect(received.filter((signal) => signal.type !== 'updated')).toEqual([{ type: 'conversation', conversation: renamed }]);
  });

  it('tells whatever shows a conversation’s people at once, known to the list or not', async () => {
    const { socket, received, waits } = setup();
    socket().send('conversation.updated', { conversationId: 'k-2' });
    socket().send('conversation.updated', { conversationId: 'k-8' });
    await waits();
    expect(received).toEqual([
      { type: 'updated', conversationId: 'k-2' },
      { type: 'updated', conversationId: 'k-8' },
    ]);
  });

  it('removes one that’s gone', async () => {
    const { socket, store, received, requests, waits } = setup();
    socket().send('conversation.updated', { conversationId: 'k-2' });
    await waits();
    await requests[0]!.answer(404, { code: 'not_found', title: 'Not found', status: 404 });
    expect(store.find('k-2')).toBeUndefined();
    expect(received).toEqual([
      { type: 'updated', conversationId: 'k-2' },
      { type: 'removed', conversationId: 'k-2' },
    ]);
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
    // Only what was said at once, before it stopped.
    expect(received).toEqual([{ type: 'updated', conversationId: 'k-2' }]);
    expect(requests).toEqual([]);
  });
});

describe('typing (Betelgeuse)', () => {
  it('shows who starts typing where, until they stop', () => {
    const { socket, typing } = setup();
    socket().send('typing.started', { conversationId: 'k-2', userId: ada.id });
    expect(typing.typists('k-2')).toEqual([ada.id]);
    socket().send('typing.stopped', { conversationId: 'k-2', userId: ada.id });
    expect(typing.typists('k-2')).toEqual([]);
  });

  it('stops showing someone as typing once their message arrives', () => {
    const { socket, typing } = setup();
    socket().send('typing.started', { conversationId: 'k-2', userId: ada.id });
    expect(typing.typists('k-2')).toEqual([ada.id]);
    socket().send('message.created', { conversationId: 'k-2', message: message(5, ada, { conversationId: 'k-2' }) });
    expect(typing.typists('k-2')).toEqual([]);
  });

  it('never shows the reader as typing', () => {
    const { socket, typing } = setup();
    socket().send('typing.started', { conversationId: 'k-2', userId: me.id });
    expect(typing.typists('k-2')).toEqual([]);
  });

  it('forgets everyone typing when the stream drops, since a stop may be missed meanwhile', () => {
    const { socket, typing } = setup();
    socket().send('typing.started', { conversationId: 'k-2', userId: ada.id });
    expect(typing.typists('k-2')).toEqual([ada.id]);
    socket().serverCloses(1006);
    expect(typing.typists('k-2')).toEqual([]);
  });

  it('stops listening when routing stops', () => {
    const { socket, typing, stop } = setup();
    stop();
    socket().send('typing.started', { conversationId: 'k-2', userId: ada.id });
    expect(typing.typists('k-2')).toEqual([]);
  });
});
