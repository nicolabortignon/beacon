// @vitest-environment jsdom
// One conversation against a stand-in server, with React Native's AppState and Expo Router's focus
// effect small stand-ins that each test moves (the screen can be blurred and focused again).

import { act, cleanup, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ada, directConversation, file, me, message, messageId, photo } from '../../test/chatFixtures';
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

function setup({ live = false, photos = false } = {}) {
  const server = fakeServer();
  const store = createConversationsStore();
  const outbox = createOutbox({ newKey: () => 'key-1' });
  const signals = createChatSignals();
  const open = createOpenConversations();
  const counts = createNotificationsStore();
  const wrapper = ({ children }: { children: ReactNode }) => createElement(LiveContext.Provider, { value: { client: null, status: live ? 'open' : 'idle' } }, children);
  const photoSource: PhotoSource | undefined = photos ? createPhotoSource(server.api, 3) : undefined;
  const hook = renderHook(() => useConversation(server.api, 'k-1', me, { store, outbox, signals, open, counts, photoSource }), { wrapper });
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
