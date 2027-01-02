// @vitest-environment jsdom
// The conversations hooks against a stand-in server, with React Native's AppState and Expo Router's
// focus effect small stand-ins that each test moves.

import { act, cleanup, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ada, directConversation, groupConversation, me, message, messageId } from '../../test/chatFixtures';
import { fakeServer } from '../../test/fakeServer';
import { LIVE_FALLBACK_POLL_MS, LiveContext } from '../live/context';
import { CONVERSATIONS_REFRESH_MS, createConversationsStore, isListLoaded } from './conversations';
import { createOutbox } from './outbox';
import { useChatSession, useConversations } from './useConversations';

const app = vi.hoisted(() => ({ state: 'active', listeners: new Set<(next: string) => void>() }));
const focus = vi.hoisted(() => ({ screens: new Set<() => void>() }));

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
      const [visit, setVisit] = React.useState(0);
      React.useEffect(() => {
        const refocus = () => setVisit((count) => count + 1);
        focus.screens.add(refocus);
        return () => {
          focus.screens.delete(refocus);
        };
      }, []);
      React.useEffect(() => effect(), [effect, visit]);
    },
  };
});

function moveApp(next: 'active' | 'inactive' | 'background') {
  app.state = next;
  act(() => {
    for (const listener of app.listeners) listener(next);
  });
}

function refocus() {
  act(() => {
    for (const screen of focus.screens) screen();
  });
}

function setup({ live = false, store = createConversationsStore() } = {}) {
  const server = fakeServer();
  const wrapper = ({ children }: { children: ReactNode }) => createElement(LiveContext.Provider, { value: { client: null, status: live ? 'open' : 'idle' } }, children);
  const hook = renderHook(() => useConversations(server.api, store), { wrapper });
  const lists = () => server.to('/conversations');
  const ids = () => hook.result.current.state.items.map((item) => item.id);
  return { ...server, store, hook, lists, ids };
}

const page = (items = [groupConversation(), directConversation({ lastMessage: { id: messageId(1), author: ada, excerpt: 'Hi', attachmentCount: 0, createdAt: '2027-01-01T07:00:00Z', deletedAt: null, removedByModerator: false } })], nextCursor: string | null = null) => ({ items, nextCursor });

beforeEach(() => {
  app.state = 'active';
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useConversations', () => {
  it('loads the first page, then the next at the end', async () => {
    const { lists, hook, ids } = setup();
    expect(lists()[0]!.path).toBe('/api/v1/conversations?limit=20');
    await lists()[0]!.answer(200, page([groupConversation()], 'c2'));
    expect(ids()).toEqual(['k-2']);
    act(() => hook.result.current.loadMore());
    expect(lists()[1]!.path).toBe('/api/v1/conversations?cursor=c2&limit=20');
    await lists()[1]!.answer(200, page([groupConversation({ id: 'k-3', lastActivityAt: '2027-01-01T01:00:00Z' })]));
    expect(ids()).toEqual(['k-2', 'k-3']);
  });

  it('shows a failure, and tries again', async () => {
    const { lists, hook, ids } = setup();
    await lists()[0]!.answer(503, { code: null });
    expect(hook.result.current.state.status).toBe('error');
    act(() => hook.result.current.retry());
    await lists()[1]!.answer(200, page());
    expect(ids()).toEqual(['k-2', 'k-1']);
  });

  it('checks the first page quietly when the list is invalidated, the tab comes back into view or the app comes back', async () => {
    const { lists, store, hook } = setup();
    await lists()[0]!.answer(200, page());
    act(() => store.invalidate());
    expect(lists()).toHaveLength(2);
    // Still loaded while it checks: no spinner.
    expect(hook.result.current.state.status).toBe('done');
    await lists()[1]!.answer(200, page([groupConversation({ name: 'Renamed' })]));
    expect(hook.result.current.state.items[0]!.name).toBe('Renamed');
    refocus();
    expect(lists()).toHaveLength(3);
    moveApp('background');
    moveApp('active');
    expect(lists()).toHaveLength(4);
  });

  it('checks every minute while in view, every five while live', async () => {
    const quiet = setup();
    await quiet.lists()[0]!.answer(200, page());
    act(() => vi.advanceTimersByTime(CONVERSATIONS_REFRESH_MS));
    expect(quiet.lists()).toHaveLength(2);
    cleanup();

    const live = setup({ live: true });
    await live.lists()[0]!.answer(200, page());
    act(() => vi.advanceTimersByTime(CONVERSATIONS_REFRESH_MS));
    expect(live.lists()).toHaveLength(1);
    act(() => vi.advanceTimersByTime(LIVE_FALLBACK_POLL_MS));
    expect(live.lists()).toHaveLength(2);
  });

  it('keeps what the store already has, checking it rather than starting afresh', async () => {
    const store = createConversationsStore();
    store.dispatch({ type: 'start', request: 'search', requestId: 1 });
    store.dispatch({ type: 'page', requestId: 1, page: page() });
    const { lists, ids } = setup({ store });
    expect(ids()).toEqual(['k-2', 'k-1']);
    expect(isListLoaded(store.snapshot())).toBe(true);
    expect(lists()).toHaveLength(1);
  });

  it('shows what the realtime routing changes in the store', async () => {
    const { lists, store, ids } = setup();
    await lists()[0]!.answer(200, page());
    act(() => {
      store.dispatch({ type: 'message', message: message(9, ada, { conversationId: 'k-1' }), own: false, counts: true });
    });
    expect(ids()).toEqual(['k-1', 'k-2']);
  });
});

describe('useChatSession', () => {
  function sessionSetup() {
    const server = fakeServer();
    const store = createConversationsStore();
    store.dispatch({ type: 'start', request: 'search', requestId: 1 });
    store.dispatch({ type: 'page', requestId: 1, page: page() });
    const outbox = createOutbox({ newKey: () => 'key-1' });
    const hook = renderHook(() => useChatSession(server.api, store, outbox));
    const sends = () => server.requests.filter((request) => request.method === 'POST');
    return { ...server, store, outbox, hook, sends };
  }

  it('moves a conversation to the top once the reader’s message is sent, without the stream', async () => {
    const { api, store, outbox, sends } = sessionSetup();
    outbox.send(api, 'k-1', 'Hello');
    await sends()[0]!.answer(201, message(9, me, { conversationId: 'k-1', body: 'Hello' }));
    expect(store.snapshot().items[0]).toMatchObject({ id: 'k-1', lastMessage: { excerpt: 'Hello' }, unreadCount: 0 });
  });

  it('fetches a new one-to-one after its first message, which the list didn’t have', async () => {
    const { api, store, outbox, sends, to } = sessionSetup();
    outbox.send(api, 'k-5', 'Hi');
    const first = message(9, me, { conversationId: 'k-5', body: 'Hi' });
    await sends()[0]!.answer(201, first);
    const fetched = directConversation({ id: 'k-5', lastMessage: { id: first.id, author: me, excerpt: 'Hi', attachmentCount: 0, createdAt: first.createdAt, deletedAt: null, removedByModerator: false }, lastActivityAt: first.createdAt });
    await to('/conversations/k-5')[0]!.answer(200, fetched);
    expect(store.snapshot().items[0]).toEqual(fetched);
  });

  it('forgets the conversations and unsent messages when the tabs go', () => {
    const { api, store, outbox, hook } = sessionSetup();
    outbox.send(api, 'k-1', 'Hello');
    hook.unmount();
    expect(store.snapshot().items).toEqual([]);
    expect(outbox.snapshot()).toEqual([]);
  });
});
