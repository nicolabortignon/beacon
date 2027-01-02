// @vitest-environment jsdom
// One conversation against a stand-in server, with React Native's AppState and Expo Router's focus
// effect small stand-ins that each test moves (the screen can be blurred and focused again).

import { act, cleanup, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ada, bo, directConversation, file, me, message, messageId, photo } from '../../test/chatFixtures';
import { fakeServer } from '../../test/fakeServer';
import { LiveContext } from '../live/context';
import { createPhotoSource, type PhotoSource } from '../media/urls';
import { createNotificationsStore } from '../notifications';
import { createConversationsStore } from './conversations';
import { createOutbox } from './outbox';
import { createChatSignals, createOpenConversations } from './signals';
import { CONVERSATION_REFRESH_MS, useConversation } from './useConversation';

const removal = { deletedAt: '2027-01-01T11:00:00Z', removedByModerator: true };

const app = vi.hoisted(() => ({ state: 'active', listeners: new Set<(next: string) => void>() }));
const focus = vi.hoisted(() => ({ focused: true, screens: new Set<(focused: boolean) => void>() }));

vi.mock('react-native', () => ({
  AppState: {
    get currentState() {
      return app.state;
    },
    addEventListener: (_type: 'change', listener: (next: string) => void) => {
      app.listeners.add(listener);
      return { remove: () => app.listeners.delete(listener) };
    },
  },
}));

vi.mock('expo-router', async () => {
  const React = await import('react');
  return {
    useFocusEffect(effect: () => undefined | (() => void)) {
      const [isFocused, setFocused] = React.useState(focus.focused);
      React.useEffect(() => {
        const listener = (next: boolean) => setFocused(next);
        focus.screens.add(listener);
        return () => {
          focus.screens.delete(listener);
        };
      }, []);
      React.useEffect(() => (isFocused ? effect() : undefined), [effect, isFocused]);
    },
  };
});

function moveApp(next: 'active' | 'inactive' | 'background') {
  app.state = next;
  act(() => {
    for (const listener of app.listeners) listener(next);
  });
}

function setFocused(next: boolean) {
  focus.focused = next;
  act(() => {
    for (const screen of focus.screens) screen(next);
  });
}

function setup({ live = false, photos = false, onReactionFailed = undefined as ((error: unknown) => void) | undefined, onReacted = undefined as ((reaction: string | null) => void) | undefined } = {}) {
  const server = fakeServer();
  const store = createConversationsStore();
  const outbox = createOutbox({ newKey: () => 'key-1' });
  const signals = createChatSignals();
  const open = createOpenConversations();
  const counts = createNotificationsStore();
  const wrapper = ({ children }: { children: ReactNode }) => createElement(LiveContext.Provider, { value: { client: null, status: live ? 'open' : 'idle' } }, children);
  const photoSource: PhotoSource | undefined = photos ? createPhotoSource(server.api, 3) : undefined;
  const hook = renderHook(() => useConversation(server.api, 'k-1', me, { store, outbox, signals, open, counts, photoSource, onReactionFailed, onReacted }), { wrapper });
  const conversationRequests = () => server.to('/conversations/k-1');
  const pages = () => server.to('/conversations/k-1/messages');
  const reads = () => server.to('/conversations/k-1/read');
  const sends = () => server.requests.filter((request) => request.method === 'POST' && request.path === '/api/v1/conversations/k-1/messages');
  const ids = () => hook.result.current.messages.map((entry) => entry.id);
  /** Answers the first load (or a check): the conversation, then its newest page. */
  const answer = async (conversation = directConversation(), page: { items: unknown[]; olderCursor: string | null } = { items: [message(1), message(2)], olderCursor: null }) => {
    await conversationRequests().at(-1)!.answer(200, conversation);
    await pages().filter((request) => request.method === 'GET').at(-1)!.answer(200, page);
  };
  return { ...server, store, outbox, signals, open, counts, hook, conversationRequests, pages, reads, sends, ids, answer };
}

beforeEach(() => {
  app.state = 'active';
  focus.focused = true;
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useConversation', () => {
  it('loads the conversation and its newest messages, for the thread', async () => {
    const { hook, pages, answer } = setup();
    expect(hook.result.current.isLoading).toBe(true);
    expect(pages()[0]!.path).toBe('/api/v1/conversations/k-1/messages?limit=20');
    await answer(directConversation(), { items: [message(1), message(2, me)], olderCursor: 'c1' });
    const { current } = hook.result;
    expect(current.conversation).toEqual(directConversation());
    expect(current.messages.map((entry) => [entry.id, entry.isOwn, entry.status])).toEqual([
      [messageId(1), false, undefined],
      [messageId(2), true, 'sent'],
    ]);
    expect(current.bodies.get(messageId(1))).toBe('Message 1');
    expect(current.hasOlder).toBe(true);
  });

  it('gives others’ messages their authors’ photos, for the avatars beside them', async () => {
    const { hook, answer } = setup({ photos: true });
    // The server's own media paths: anything else reads as no photo.
    const media = '0190a3c4-5e6f-7a8b-9c0d-1e2f3a4b5c6d';
    const photo = { thumb: `/api/v1/media/${media}/thumb`, large: `/api/v1/media/${media}/large` };
    await answer(directConversation(), { items: [message(1, { ...ada, photo }), message(2, me)], olderCursor: null });
    const [theirs, mine] = hook.result.current.messages;
    expect(theirs?.authorPhoto?.uri).toMatch(new RegExp(`/api/v1/media/${media}/thumb$`));
    expect(mine?.authorPhoto).toBeUndefined();
  });

  it('says why it couldn’t load, and loads again', async () => {
    const { hook, conversationRequests, pages, answer } = setup();
    await conversationRequests()[0]!.answer(404, { code: 'not_found', status: 404, title: 'Not found' });
    await pages()[0]!.answer(200, { items: [], olderCursor: null });
    expect(hook.result.current.error).toMatchObject({ status: 404, code: 'not_found' });
    act(() => hook.result.current.reload());
    await answer();
    expect(hook.result.current.error).toBeNull();
  });

  it('captures the last read message once, when something was unread', async () => {
    const { hook, signals, answer } = setup();
    await answer(directConversation({ unreadCount: 1, lastReadMessageId: messageId(1) }));
    expect(hook.result.current.lastReadMessageId).toBe(messageId(1));
    act(() => signals.emit({ type: 'message', message: message(3) }));
    expect(hook.result.current.lastReadMessageId).toBe(messageId(1));

    cleanup();
    const nothingUnread = setup();
    await nothingUnread.answer(directConversation({ lastReadMessageId: messageId(2) }));
    expect(nothingUnread.hook.result.current.lastReadMessageId).toBeUndefined();
  });

  describe('marking read', () => {
    it('marks the newest message read while it’s on screen, and takes the counts', async () => {
      const { reads, counts, store, answer } = setup();
      store.dispatch({ type: 'start', request: 'search', requestId: 1 });
      store.dispatch({ type: 'page', requestId: 1, page: { items: [directConversation({ unreadCount: 1 })], nextCursor: null } });
      await answer(directConversation({ unreadCount: 1, lastReadMessageId: messageId(1) }));
      expect(reads().map((request) => request.body)).toEqual([{ upTo: messageId(2) }]);
      await reads()[0]!.answer(200, { notifications: 3, chat: 0 });
      expect(counts.counts()).toEqual({ notifications: 3, chat: 0 });
      expect(store.find('k-1')!.unreadCount).toBe(0);
    });

    it('waits while the screen is blurred or the app is away, and marks on return', async () => {
      const { reads, signals, answer } = setup();
      await answer(directConversation({ lastReadMessageId: messageId(2) }));
      setFocused(false);
      act(() => signals.emit({ type: 'message', message: message(3) }));
      expect(reads()).toEqual([]);
      setFocused(true);
      expect(reads().map((request) => request.body)).toEqual([{ upTo: messageId(3) }]);
      await reads()[0]!.answer(200, { notifications: 0, chat: 0 });

      moveApp('background');
      act(() => signals.emit({ type: 'message', message: message(4) }));
      expect(reads()).toHaveLength(1);
    });

    it('doesn’t mark the reader’s own message, which sending marked', async () => {
      const { reads, answer } = setup();
      await answer(directConversation({ lastReadMessageId: messageId(2) }), { items: [message(1), message(2, me)], olderCursor: null });
      expect(reads()).toEqual([]);
    });

    it('holds the conversation open while it’s focused', async () => {
      const { open } = setup();
      expect(open.isOpen('k-1')).toBe(true);
      setFocused(false);
      expect(open.isOpen('k-1')).toBe(false);
    });
  });

  describe('live', () => {
    it('adds messages as they arrive, once each, and keeps those that come while it loads', async () => {
      const { hook, signals, ids, answer } = setup();
      act(() => signals.emit({ type: 'message', message: message(3) }));
      await answer();
      expect(ids()).toEqual([messageId(1), messageId(2), messageId(3)]);
      act(() => signals.emit({ type: 'message', message: message(3) }));
      act(() => signals.emit({ type: 'message', message: message(9, ada, { conversationId: 'k-9' }) }));
      expect(ids()).toEqual([messageId(1), messageId(2), messageId(3)]);
      expect(hook.result.current.removed).toBe(false);
    });

    it('takes the conversation as it is now, and says when the reader is no longer in it', async () => {
      const { hook, signals, reads, answer } = setup();
      await answer(directConversation({ lastReadMessageId: messageId(2) }));
      const disabled = directConversation({ viewer: { canSend: false, canRename: false, canManageMembers: false, canLeave: false, history: 'from_start' } });
      act(() => signals.emit({ type: 'conversation', conversation: disabled }));
      expect(hook.result.current.conversation).toEqual(disabled);
      act(() => signals.emit({ type: 'removed', conversationId: 'k-1' }));
      expect(hook.result.current.removed).toBe(true);
      act(() => signals.emit({ type: 'message', message: message(5) }));
      expect(reads()).toEqual([]);
    });

    it('shows a message a moderator removed as a tombstone in its place', async () => {
      const { hook, signals, ids, answer } = setup();
      await answer(directConversation({ lastReadMessageId: messageId(2) }));
      act(() => signals.emit({ type: 'removal', conversationId: 'k-1', messageId: messageId(1), removal }));
      act(() => signals.emit({ type: 'removal', conversationId: 'k-9', messageId: messageId(2), removal }));
      expect(ids()).toEqual([messageId(1), messageId(2)]);
      expect(hook.result.current.messages[0]).toMatchObject({ text: '', ...removal });
      expect(hook.result.current.messages[1]).toMatchObject({ text: 'Message 2' });
      expect(hook.result.current.bodies.get(messageId(1))).toBe('');
    });

    it('keeps a removal heard while it loads, or while a check was on its way', async () => {
      const { hook, signals, answer } = setup();
      act(() => signals.emit({ type: 'removal', conversationId: 'k-1', messageId: messageId(2), removal }));
      await answer(directConversation({ lastReadMessageId: messageId(2) }));
      expect(hook.result.current.messages[1]).toMatchObject({ text: '', ...removal });

      // A check made before message 1 was removed brings it back whole: it stays removed.
      act(() => signals.emit({ type: 'resync' }));
      act(() => signals.emit({ type: 'removal', conversationId: 'k-1', messageId: messageId(1), removal }));
      await answer(directConversation({ lastReadMessageId: messageId(2) }));
      expect(hook.result.current.messages.map((entry) => entry.removedByModerator)).toEqual([true, true]);
    });

    it('looks at the newest page again on resync, and when the app comes back', async () => {
      const { signals, pages, ids, answer } = setup();
      await answer(directConversation({ lastReadMessageId: messageId(9) }));
      act(() => signals.emit({ type: 'resync' }));
      await answer(directConversation({ lastReadMessageId: messageId(9) }), { items: [message(2), message(3)], olderCursor: 'c2' });
      expect(ids()).toEqual([messageId(1), messageId(2), messageId(3)]);
      moveApp('background');
      moveApp('active');
      expect(pages()).toHaveLength(3);
    });

    it('checks every 15 seconds while on screen and the stream isn’t live', async () => {
      const { pages, answer } = setup();
      await answer();
      act(() => vi.advanceTimersByTime(CONVERSATION_REFRESH_MS));
      expect(pages()).toHaveLength(2);
      setFocused(false);
      act(() => vi.advanceTimersByTime(CONVERSATION_REFRESH_MS));
      expect(pages()).toHaveLength(2);
    });
  });

  it('loads older messages above, one page at a time, and says when that fails', async () => {
    const { hook, pages, ids, answer } = setup();
    await answer(directConversation(), { items: [message(3), message(4)], olderCursor: 'c3' });
    act(() => hook.result.current.loadOlder());
    expect(hook.result.current.isLoadingOlder).toBe(true);
    expect(pages()[1]!.path).toBe('/api/v1/conversations/k-1/messages?before=c3&limit=20');
    await pages()[1]!.answer(503, {});
    expect(hook.result.current.olderError).toMatchObject({ status: 503 });
    act(() => hook.result.current.loadOlder());
    await pages()[2]!.answer(200, { items: [message(1), message(2)], olderCursor: null });
    expect(ids()).toEqual([messageId(1), messageId(2), messageId(3), messageId(4)]);
    expect(hook.result.current.hasOlder).toBe(false);
    expect(hook.result.current.olderError).toBeNull();
  });

  describe('sending', () => {
    it('shows the message at once as sending, then the server’s in its place', async () => {
      const { hook, sends, ids, answer } = setup();
      await answer(directConversation({ lastReadMessageId: messageId(2) }));
      act(() => hook.result.current.send('Hello'));
      expect(hook.result.current.messages.at(-1)).toMatchObject({ id: 'local-key-1', isOwn: true, status: 'sending', text: 'Hello' });
      expect(hook.result.current.bodies.get('local-key-1')).toBe('Hello');
      await sends()[0]!.answer(201, message(3, me, { body: 'Hello' }));
      expect(ids()).toEqual([messageId(1), messageId(2), messageId(3)]);
      expect(hook.result.current.messages.at(-1)!.status).toBe('sent');
    });

    it('marks a failed message, offers it again, and fetches the conversation when the reader may no longer send', async () => {
      const { hook, sends, conversationRequests, answer } = setup();
      await answer(directConversation({ lastReadMessageId: messageId(2) }));
      act(() => hook.result.current.send('Hello'));
      await sends()[0]!.answer(403, { code: 'forbidden', status: 403, title: 'Forbidden' });
      expect(hook.result.current.messages.at(-1)!.status).toBe('failed');
      expect(hook.result.current.failureOf('local-key-1')).toMatchObject({ retryable: false, forbidden: true });
      expect(conversationRequests()).toHaveLength(2);

      act(() => hook.result.current.retry('local-key-1'));
      expect(hook.result.current.messages.at(-1)!.status).toBe('sending');
      await sends()[1]!.answer(403, { code: 'forbidden', status: 403, title: 'Forbidden' });
      act(() => hook.result.current.discard('local-key-1'));
      expect(hook.result.current.messages.map((entry) => entry.id)).toEqual([messageId(1), messageId(2)]);
    });

    it('sends attachments with the message, showing them at once, then the server’s', async () => {
      const { hook, sends, answer } = setup();
      await answer(directConversation({ lastReadMessageId: messageId(2) }));
      const attachments = [photo('m-1', 'A cat'), file('m-2')];
      act(() => hook.result.current.send('', attachments));
      expect(hook.result.current.messages.at(-1)).toMatchObject({ id: 'local-key-1', status: 'sending', text: '', attachmentSummary: '2 attachments' });
      expect(hook.result.current.attachments.get('local-key-1')).toEqual(attachments);
      expect(sends()[0]!.body).toEqual({ body: '', attachments: [{ id: 'm-1', altText: 'A cat' }, { id: 'm-2' }] });

      const delivered = message(3, me, { body: '', attachments });
      await sends()[0]!.answer(201, delivered);
      expect(hook.result.current.messages.at(-1)).toMatchObject({ id: messageId(3), status: 'sent', attachmentSummary: '2 attachments' });
      expect(hook.result.current.attachments.get(messageId(3))).toEqual(attachments);
      expect(hook.result.current.attachments.has('local-key-1')).toBe(false);
    });

    it('has the attachments of the messages loaded, and none for a removed one', async () => {
      const { hook, signals, answer } = setup();
      await answer(directConversation(), { items: [message(1, ada, { body: '', attachments: [photo('m-1')] }), message(2)], olderCursor: null });
      expect(hook.result.current.attachments.get(messageId(1))).toEqual([photo('m-1')]);
      expect(hook.result.current.attachments.has(messageId(2))).toBe(false);
      act(() => signals.emit({ type: 'removal', conversationId: 'k-1', messageId: messageId(1), removal }));
      expect(hook.result.current.attachments.has(messageId(1))).toBe(false);
    });

    it('shows no attachments once the reader is removed, pending ones included; messages still say what they had', async () => {
      const { hook, signals, answer } = setup();
      await answer(directConversation({ lastReadMessageId: messageId(2) }), { items: [message(1, ada, { body: '', attachments: [photo('m-1')] }), message(2)], olderCursor: null });
      act(() => hook.result.current.send('', [file('m-2')]));
      expect([...hook.result.current.attachments.keys()]).toEqual([messageId(1), 'local-key-1']);

      act(() => signals.emit({ type: 'removed', conversationId: 'k-1' }));
      expect(hook.result.current.removed).toBe(true);
      expect(hook.result.current.attachments.size).toBe(0);
      expect(hook.result.current.messages.find((entry) => entry.id === messageId(1))).toMatchObject({ attachmentSummary: 'Photo' });
      // A message that comes after (a replayed event) has none shown either.
      act(() => signals.emit({ type: 'message', message: message(3, ada, { attachments: [photo('m-3')] }) }));
      expect(hook.result.current.attachments.size).toBe(0);
    });

    it('deletes the uploads of a message the reader deletes after it wasn’t sent', async () => {
      const { hook, sends, requests, answer } = setup();
      await answer(directConversation({ lastReadMessageId: messageId(2) }));
      act(() => hook.result.current.send('Look', [photo('m-1'), file('m-2')]));
      await sends()[0]!.answer(422, {
        code: 'validation_failed',
        status: 422,
        title: 'Validation failed',
        errors: [{ field: 'attachments[0].id', message: 'This upload isn’t available.' }],
      });
      expect(hook.result.current.failureOf('local-key-1')).toMatchObject({ retryable: false, reason: 'This upload isn’t available.' });
      act(() => hook.result.current.discard('local-key-1'));
      expect(requests.filter((request) => request.method === 'DELETE').map((request) => request.path)).toEqual(['/api/v1/uploads/m-1', '/api/v1/uploads/m-2']);
    });
  });
});

const reactions = (counts: Partial<Record<'like' | 'love', number>>, viewerReaction: 'like' | 'love' | null = null) => {
  const all = { like: 0, love: 0, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0, ...counts };
  return { counts: all, total: Object.values(all).reduce((sum, count) => sum + count, 0), viewerReaction };
};
const quoteOf = (n: number, excerpt = `Message ${n}`) => ({ state: 'visible' as const, id: messageId(n), author: ada, excerpt, attachmentCount: 0 });

describe('message actions', () => {
  const reactionRequests = (server: ReturnType<typeof setup>) => server.to(`/conversations/k-1/messages/${messageId(1)}/reaction`);

  describe('reacting', () => {
    it('shows the reader’s reaction at once, sends it, and takes the server’s answer', async () => {
      const onReacted = vi.fn();
      const server = setup({ onReacted });
      await server.answer(directConversation(), { items: [message(1, ada, { reactions: reactions({ like: 1 }) }), message(2)], olderCursor: null });
      act(() => server.hook.result.current.react(messageId(1), 'love'));
      expect(server.hook.result.current.messages[0]!.reactions).toEqual([
        { type: 'like', emoji: '👍', label: 'Like', count: 1, isMine: false },
        { type: 'love', emoji: '❤️', label: 'Love', count: 1, isMine: true },
      ]);
      expect(reactionRequests(server).map((request) => [request.method, request.body])).toEqual([['PUT', { type: 'love' }]]);
      await reactionRequests(server)[0]!.answer(200, reactions({ like: 1, love: 2 }, 'love'));
      expect(server.hook.result.current.messages[0]!.reactions?.map((chip) => [chip.type, chip.count, chip.isMine])).toEqual([
        ['like', 1, false],
        ['love', 2, true],
      ]);
      expect(onReacted).toHaveBeenCalledWith('love');
    });

    it('takes the reaction back with a chip pressed again', async () => {
      const server = setup();
      await server.answer(directConversation(), { items: [message(1, ada, { reactions: reactions({ like: 2 }, 'like') })], olderCursor: null });
      act(() => server.hook.result.current.react(messageId(1), null));
      expect(server.hook.result.current.messages[0]!.reactions).toEqual([{ type: 'like', emoji: '👍', label: 'Like', count: 1, isMine: false }]);
      expect(reactionRequests(server)[0]!.method).toBe('DELETE');
    });

    it('goes back to the server’s reaction when it fails, and says so', async () => {
      const onReactionFailed = vi.fn();
      const server = setup({ onReactionFailed });
      await server.answer(directConversation(), { items: [message(1, ada, { reactions: reactions({ like: 1 }) })], olderCursor: null });
      act(() => server.hook.result.current.react(messageId(1), 'like'));
      await reactionRequests(server)[0]!.answer(403, { code: 'forbidden', status: 403, title: 'Forbidden', detail: 'This message was deleted.' });
      expect(server.hook.result.current.messages[0]!.reactions).toEqual([{ type: 'like', emoji: '👍', label: 'Like', count: 1, isMine: false }]);
      expect(onReactionFailed).toHaveBeenCalledWith(expect.objectContaining({ status: 403, detail: 'This message was deleted.' }));
    });

    it('sends one request at a time, then the latest choice', async () => {
      const onReacted = vi.fn();
      const server = setup({ onReacted });
      await server.answer(directConversation(), { items: [message(1)], olderCursor: null });
      act(() => server.hook.result.current.react(messageId(1), 'like'));
      act(() => server.hook.result.current.react(messageId(1), 'love'));
      expect(reactionRequests(server)).toHaveLength(1);
      expect(server.hook.result.current.messages[0]!.reactions?.map((chip) => chip.type)).toEqual(['love']);
      await reactionRequests(server)[0]!.answer(200, reactions({ like: 1 }, 'like'));
      expect(reactionRequests(server).map((request) => request.body)).toEqual([{ type: 'like' }, { type: 'love' }]);
      expect(onReacted).not.toHaveBeenCalled();
      await reactionRequests(server)[1]!.answer(200, reactions({ love: 1 }, 'love'));
      expect(onReacted).toHaveBeenCalledWith('love');
    });

    it('takes everyone’s counts live, and the reader’s own reaction from another device', async () => {
      const server = setup();
      await server.answer(directConversation(), { items: [message(1, ada, { reactions: reactions({ like: 1 }, 'like') })], olderCursor: null });
      act(() => server.signals.emit({ type: 'reactions', conversationId: 'k-1', messageId: messageId(1), counts: reactions({ like: 3 }).counts, total: 3 }));
      expect(server.hook.result.current.messages[0]!.reactions).toEqual([{ type: 'like', emoji: '👍', label: 'Like', count: 3, isMine: true }]);
      act(() => server.signals.emit({ type: 'ownReaction', conversationId: 'k-1', messageId: messageId(1), reaction: null }));
      act(() => server.signals.emit({ type: 'reactions', conversationId: 'k-9', messageId: messageId(1), counts: reactions({}).counts, total: 0 }));
      expect(server.hook.result.current.messages[0]!.reactions).toEqual([{ type: 'like', emoji: '👍', label: 'Like', count: 3, isMine: false }]);
    });

    it('holds live counts while the reader’s own reaction is on its way, then takes the latest', async () => {
      const server = setup();
      await server.answer(directConversation(), { items: [message(1)], olderCursor: null });
      act(() => server.hook.result.current.react(messageId(1), 'like'));
      // Already counting the reader's like: shown now, it would count it twice.
      act(() => server.signals.emit({ type: 'reactions', conversationId: 'k-1', messageId: messageId(1), counts: reactions({ like: 2 }).counts, total: 2 }));
      expect(server.hook.result.current.messages[0]!.reactions?.map((chip) => chip.count)).toEqual([1]);
      await reactionRequests(server)[0]!.answer(200, reactions({ like: 1 }, 'like'));
      expect(server.hook.result.current.messages[0]!.reactions).toEqual([{ type: 'like', emoji: '👍', label: 'Like', count: 2, isMine: true }]);
    });

    it('holds the reader’s own reaction heard live while their request for it is on its way, so the count doesn’t dip', async () => {
      const server = setup();
      await server.answer(directConversation(), { items: [message(1, ada, { reactions: reactions({ like: 2 }) })], olderCursor: null });
      act(() => server.hook.result.current.react(messageId(1), 'like'));
      const chip = () => server.hook.result.current.messages[0]!.reactions?.map((entry) => [entry.type, entry.count, entry.isMine]);
      expect(chip()).toEqual([['like', 3, true]]);
      // The stream tells this device too, before the request's answer and before the counts.
      act(() => server.signals.emit({ type: 'ownReaction', conversationId: 'k-1', messageId: messageId(1), reaction: 'like' }));
      expect(chip()).toEqual([['like', 3, true]]);
      await reactionRequests(server)[0]!.answer(200, reactions({ like: 3 }, 'like'));
      expect(chip()).toEqual([['like', 3, true]]);
    });

    it('takes the own reaction it held once the answer is in, as it takes held counts', async () => {
      const server = setup();
      await server.answer(directConversation(), { items: [message(1)], olderCursor: null });
      act(() => server.hook.result.current.react(messageId(1), 'like'));
      // Changed on another of the reader's devices after this one's request reached the server.
      act(() => server.signals.emit({ type: 'ownReaction', conversationId: 'k-1', messageId: messageId(1), reaction: 'love' }));
      act(() => server.signals.emit({ type: 'reactions', conversationId: 'k-1', messageId: messageId(1), counts: reactions({ love: 1 }).counts, total: 1 }));
      await reactionRequests(server)[0]!.answer(200, reactions({ like: 1 }, 'like'));
      expect(server.hook.result.current.messageById.get(messageId(1))!.reactions).toEqual(reactions({ love: 1 }, 'love'));
      expect(server.hook.result.current.messages[0]!.reactions).toEqual([{ type: 'love', emoji: '❤️', label: 'Love', count: 1, isMine: true }]);
    });

    it('takes the own reaction it held when the request fails', async () => {
      const server = setup();
      await server.answer(directConversation(), { items: [message(1)], olderCursor: null });
      act(() => server.hook.result.current.react(messageId(1), 'like'));
      act(() => server.signals.emit({ type: 'ownReaction', conversationId: 'k-1', messageId: messageId(1), reaction: 'love' }));
      await reactionRequests(server)[0]!.answer(503, {});
      expect(server.hook.result.current.messageById.get(messageId(1))!.reactions.viewerReaction).toBe('love');
    });
  });

  describe('deleting', () => {
    const deletions = (server: ReturnType<typeof setup>) => server.to(`/conversations/k-1/messages/${messageId(1)}`).filter((request) => request.method === 'DELETE');

    it('shows the message as a tombstone at once, and quotes of it as deleted once the server has it', async () => {
      const server = setup();
      await server.answer(directConversation(), { items: [message(1, me, { reactions: reactions({ like: 1 }) }), message(2, ada, { replyTo: quoteOf(1) })], olderCursor: null });
      let result: Promise<unknown> | undefined;
      act(() => {
        result = server.hook.result.current.remove(messageId(1));
      });
      expect(server.hook.result.current.messages[0]).toMatchObject({ text: '', removedByModerator: false });
      expect(server.hook.result.current.messages[0]!.deletedAt).toEqual(expect.any(String));
      expect(server.hook.result.current.messages[0]).not.toHaveProperty('reactions');
      await deletions(server)[0]!.answer(204);
      await expect(result).resolves.toEqual({ ok: true, data: undefined });
      expect(server.hook.result.current.messages[0]).toMatchObject({ text: '', removedByModerator: false });
      expect(server.hook.result.current.messages[1]!.quote).toEqual({ state: 'deleted', targetId: messageId(1), authorName: 'Ada Lovelace' });
    });

    it('brings the message back when deleting fails', async () => {
      const server = setup();
      await server.answer(directConversation(), { items: [message(1, me)], olderCursor: null });
      let result: Promise<unknown> | undefined;
      act(() => {
        result = server.hook.result.current.remove(messageId(1));
      });
      await deletions(server)[0]!.answer(503, {});
      await expect(result).resolves.toMatchObject({ ok: false, error: { status: 503 } });
      expect(server.hook.result.current.messages[0]).toMatchObject({ text: 'Message 1' });
      expect(server.hook.result.current.messages[0]).not.toHaveProperty('deletedAt');
    });

    it('keeps it deleted when a check made before brings it back whole', async () => {
      const server = setup();
      await server.answer(directConversation(), { items: [message(1, me)], olderCursor: null });
      act(() => server.signals.emit({ type: 'resync' }));
      act(() => void server.hook.result.current.remove(messageId(1)));
      await deletions(server)[0]!.answer(204);
      await server.answer(directConversation(), { items: [message(1, me)], olderCursor: null });
      expect(server.hook.result.current.messages[0]).toMatchObject({ text: '' });
    });
  });

  describe('editing', () => {
    const edits = (server: ReturnType<typeof setup>) => server.to(`/conversations/k-1/messages/${messageId(1)}`).filter((request) => request.method === 'PATCH');

    it('sends the new body, then takes the server’s copy and shows the new text in quotes of it', async () => {
      const server = setup();
      await server.answer(directConversation(), { items: [message(1, me), message(2, ada, { replyTo: quoteOf(1) })], olderCursor: null });
      let result: Promise<unknown> | undefined;
      act(() => {
        result = server.hook.result.current.edit(messageId(1), 'Lunch at **two**?');
      });
      expect(edits(server)[0]!.body).toEqual({ body: 'Lunch at **two**?' });
      // Not shown until the server has it.
      expect(server.hook.result.current.messages[0]!.text).toBe('Message 1');
      const saved = message(1, me, { body: 'Lunch at **two**?', editedAt: '2027-01-01T10:20:00Z' });
      await edits(server)[0]!.answer(200, saved);
      await expect(result).resolves.toEqual({ ok: true, data: saved });
      expect(server.hook.result.current.messages[0]).toMatchObject({ text: 'Lunch at two?', editedAt: '2027-01-01T10:20:00Z' });
      expect(server.hook.result.current.bodies.get(messageId(1))).toBe('Lunch at **two**?');
      expect(server.hook.result.current.messages[1]!.quote).toMatchObject({ text: 'Lunch at two?' });
    });

    it('says why the server refused, leaving the message as it was', async () => {
      const server = setup();
      await server.answer(directConversation(), { items: [message(1, me)], olderCursor: null });
      let result: Promise<unknown> | undefined;
      act(() => {
        result = server.hook.result.current.edit(messageId(1), 'Too late');
      });
      await edits(server)[0]!.answer(403, { code: 'forbidden', status: 403, title: 'Forbidden', detail: 'Messages can be edited for 24 hours after they’re sent.' });
      await expect(result).resolves.toMatchObject({ ok: false, error: { detail: 'Messages can be edited for 24 hours after they’re sent.' } });
      expect(server.hook.result.current.messages[0]!.text).toBe('Message 1');
    });

    it('keeps a message deleted while its edit was on its way deleted when the edit’s answer comes', async () => {
      const server = setup();
      await server.answer(directConversation(), { items: [message(1, me)], olderCursor: null });
      let result: Promise<unknown> | undefined;
      act(() => {
        result = server.hook.result.current.edit(messageId(1), 'Lunch at two?');
      });
      // Deleted on another of the reader's devices before the edit's answer.
      act(() => server.signals.emit({ type: 'removal', conversationId: 'k-1', messageId: messageId(1), removal: { deletedAt: removal.deletedAt, removedByModerator: false } }));
      await edits(server)[0]!.answer(200, message(1, me, { body: 'Lunch at two?', editedAt: '2027-01-01T10:20:00Z' }));
      await result;
      expect(server.hook.result.current.messages[0]).toMatchObject({ text: '', deletedAt: removal.deletedAt });
      expect(server.hook.result.current.bodies.get(messageId(1))).toBe('');
    });

    it('keeps a live edit when a check made before it brings the old text back', async () => {
      const server = setup();
      await server.answer(directConversation(), { items: [message(1), message(2, bo, { replyTo: quoteOf(1) })], olderCursor: null });
      act(() => server.signals.emit({ type: 'resync' }));
      act(() =>
        server.signals.emit({ type: 'edit', conversationId: 'k-1', edit: { messageId: messageId(1), body: 'Fixed', excerpt: 'Fixed', editedAt: '2027-01-01T10:20:00Z' } }),
      );
      await server.answer(directConversation(), { items: [message(1), message(2, bo, { replyTo: quoteOf(1) })], olderCursor: null });
      expect(server.hook.result.current.messages[0]).toMatchObject({ text: 'Fixed', editedAt: '2027-01-01T10:20:00Z' });
      expect(server.hook.result.current.messages[1]!.quote).toMatchObject({ text: 'Fixed' });
      // A later check that has a newer edit takes it.
      act(() => server.signals.emit({ type: 'resync' }));
      await server.answer(directConversation(), { items: [message(1, ada, { body: 'Fixed again', editedAt: '2027-01-01T10:25:00Z' })], olderCursor: null });
      expect(server.hook.result.current.messages[0]).toMatchObject({ text: 'Fixed again', editedAt: '2027-01-01T10:25:00Z' });
    });

    it('keeps the reader’s own edit when a check made before it brings the old text back', async () => {
      const server = setup();
      await server.answer(directConversation(), { items: [message(1, me)], olderCursor: null });
      act(() => server.signals.emit({ type: 'resync' }));
      act(() => void server.hook.result.current.edit(messageId(1), 'Lunch at two?'));
      await edits(server)[0]!.answer(200, message(1, me, { body: 'Lunch at two?', editedAt: '2027-01-01T10:20:00Z' }));
      await server.answer(directConversation(), { items: [message(1, me)], olderCursor: null });
      expect(server.hook.result.current.messages[0]).toMatchObject({ text: 'Lunch at two?', editedAt: '2027-01-01T10:20:00Z' });
    });

    it('takes others’ edits live, in the message and quotes of it', async () => {
      const server = setup();
      await server.answer(directConversation(), { items: [message(1), message(2, bo, { replyTo: quoteOf(1) })], olderCursor: null });
      act(() =>
        server.signals.emit({ type: 'edit', conversationId: 'k-1', edit: { messageId: messageId(1), body: 'Fixed', excerpt: 'Fixed', editedAt: '2027-01-01T10:20:00Z' } }),
      );
      expect(server.hook.result.current.messages[0]).toMatchObject({ text: 'Fixed', editedAt: '2027-01-01T10:20:00Z' });
      expect(server.hook.result.current.messages[1]!.quote).toMatchObject({ text: 'Fixed' });
    });
  });

  describe('replying', () => {
    it('sends the message a reply answers, showing its quote while it goes', async () => {
      const server = setup();
      await server.answer(directConversation({ lastReadMessageId: messageId(2) }));
      act(() => server.hook.result.current.send('Yes', [], { id: messageId(1), quote: quoteOf(1, 'Lunch?') }));
      expect(server.hook.result.current.messages.at(-1)).toMatchObject({ id: 'local-key-1', status: 'sending', quote: { state: 'visible', targetId: messageId(1), text: 'Lunch?' } });
      expect(server.sends()[0]!.body).toEqual({ body: 'Yes', replyToId: messageId(1) });
    });

    it('finds a quoted message in older pages, at most five of them', async () => {
      const server = setup();
      await server.answer(directConversation(), { items: [message(20)], olderCursor: 'c20' });
      let found: Promise<boolean> | undefined;
      act(() => {
        found = server.hook.result.current.findMessage(messageId(5));
      });
      // Pages of 50, the most the server gives, so five of them look through 250 messages.
      expect(server.pages()[1]!.path).toBe('/api/v1/conversations/k-1/messages?before=c20&limit=50');
      await server.pages()[1]!.answer(200, { items: [message(10)], olderCursor: 'c10' });
      expect(server.pages()[2]!.path).toBe('/api/v1/conversations/k-1/messages?before=c10&limit=50');
      await server.pages()[2]!.answer(200, { items: [message(5)], olderCursor: 'c5' });
      await expect(found).resolves.toBe(true);
      expect(server.ids()).toEqual([messageId(5), messageId(10), messageId(20)]);

      let missing: Promise<boolean> | undefined;
      act(() => {
        missing = server.hook.result.current.findMessage(messageId(99));
      });
      for (let page = 0; page < 5; page += 1) await server.pages().at(-1)!.answer(200, { items: [message(4 - page)], olderCursor: `c${4 - page}` });
      await expect(missing).resolves.toBe(false);
      expect(server.pages()).toHaveLength(8);
    });

    it('knows a loaded message at once', async () => {
      const server = setup();
      await server.answer();
      await expect(server.hook.result.current.findMessage(messageId(1))).resolves.toBe(true);
      expect(server.pages()).toHaveLength(1);
    });
  });
});
