// @vitest-environment jsdom
// Typing in an open conversation (Betelgeuse), against a real @beacon/realtime client over fake
// sockets, a stand-in server, and small stand-ins for React Native's AppState and Expo Router's focus
// effect that each test moves: the composer's signals on the stream, and the names the typing line shows.

import type { Conversation } from '@beacon/core';
import type { ChatMessage } from '@beacon/ui-native';
import { act, cleanup, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ada, bo, cy, directConversation, groupConversation, me, member } from '../../test/chatFixtures';
import { fakeRealtimeClient } from '../../test/fakeRealtime';
import { fakeServer } from '../../test/fakeServer';
import { LiveContext } from '../live/context';
import { createTypingStore } from './typing';
import { useTypingNames, useTypingSignals, useTypists } from './useChatTyping';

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

function moveApp(next: 'active' | 'background') {
  app.state = next;
  act(() => {
    for (const listener of [...app.listeners]) listener(next);
  });
}

function setFocused(next: boolean) {
  focus.focused = next;
  act(() => {
    for (const listener of [...focus.screens]) listener(next);
  });
}

afterEach(() => {
  cleanup();
  app.state = 'active';
  focus.focused = true;
});

describe('useTypingSignals', () => {
  function setup(enabled = true) {
    const { client, socket } = fakeRealtimeClient();
    const wrapper = ({ children }: { children: ReactNode }) => createElement(LiveContext.Provider, { value: { client, status: client.status } }, children);
    const hook = renderHook(({ on }: { on: boolean }) => useTypingSignals('k-1', on), { wrapper, initialProps: { on: enabled } });
    const said = () => socket().clientMessages.map((text) => JSON.parse(text) as { type: string }).filter((message) => message.type.startsWith('typing.'));
    return { client, socket, hook, said };
  }

  it('says the reader is typing, and that they stopped', () => {
    const { hook, said } = setup();
    act(() => hook.result.current.onTyping());
    act(() => hook.result.current.onTypingStop());
    expect(said()).toEqual([
      { type: 'typing.start', data: { conversationId: 'k-1' } },
      { type: 'typing.stop', data: { conversationId: 'k-1' } },
    ]);
  });

  it('stops when the screen loses focus, the app goes to the background, or the screen closes', () => {
    const { hook, said } = setup();
    act(() => hook.result.current.onTyping());
    setFocused(false);
    setFocused(true);
    act(() => hook.result.current.onTyping());
    moveApp('background');
    moveApp('active');
    act(() => hook.result.current.onTyping());
    hook.unmount();
    expect(said().map((message) => message.type)).toEqual(['typing.start', 'typing.stop', 'typing.start', 'typing.stop', 'typing.start', 'typing.stop']);
  });

  it('says nothing when the reader can’t type there (no messages yet, or can’t send)', () => {
    const { hook, said } = setup(false);
    act(() => hook.result.current.onTyping());
    act(() => hook.result.current.onTypingStop());
    expect(said()).toEqual([]);
  });

  it('has nothing to stop after the stream drops: the new socket shows the reader typing nowhere', () => {
    const { hook, socket, said } = setup();
    act(() => hook.result.current.onTyping());
    act(() => socket().serverCloses(1006));
    act(() => hook.result.current.onTypingStop());
    expect(said().map((message) => message.type)).toEqual(['typing.start']);
  });
});

describe('useTypists', () => {
  it('follows who is typing in the conversation', () => {
    const store = createTypingStore();
    const hook = renderHook(() => useTypists('k-1', store));
    expect(hook.result.current).toEqual([]);
    act(() => store.started('k-1', ada.id));
    act(() => store.started('k-2', bo.id));
    expect(hook.result.current).toEqual([ada.id]);
  });
});

describe('useTypingNames', () => {
  const thread = (...authors: (typeof ada)[]): ChatMessage[] =>
    authors.map((author, n) => ({ id: `m-${n}`, authorId: author.id, authorName: author.displayName, text: 'Hi', sentAt: '2027-01-01T10:00:00Z', isOwn: author.id === me.id }));

  function setup(conversation: Conversation, messages: ChatMessage[], typists: readonly string[]) {
    const server = fakeServer();
    const hook = renderHook(({ people }: { people: readonly string[] }) => useTypingNames(server.api, conversation, messages, people), { initialProps: { people: typists } });
    return { ...server, hook, fetches: () => server.to(`/conversations/${conversation.id}/members`) };
  }

  it('names a one-to-one’s other person, and group members it lists or who wrote, without asking', () => {
    expect(setup(directConversation(), [], [ada.id]).hook.result.current).toEqual(['Ada Lovelace']);
    const group = setup(groupConversation({ members: [member(ada)] }), thread(bo), [bo.id, ada.id]);
    expect(group.hook.result.current).toEqual(['Bo Diddley', 'Ada Lovelace']);
    expect(group.fetches()).toEqual([]);
  });

  it('looks up someone it doesn’t know once, among the group’s people, and names them then', async () => {
    const { hook, fetches } = setup(groupConversation({ members: [member(ada)] }), [], [cy.id]);
    expect(hook.result.current).toEqual([]);
    expect(fetches()).toHaveLength(1);
    await act(() => fetches()[0]!.answer(200, { items: [member(me), member(ada), member(cy)] }));
    expect(hook.result.current).toEqual(['Cy Twombly']);
    hook.rerender({ people: [] });
    hook.rerender({ people: [cy.id] });
    expect(fetches()).toHaveLength(1);
  });
});
