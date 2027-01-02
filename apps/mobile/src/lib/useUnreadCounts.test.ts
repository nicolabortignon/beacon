// @vitest-environment jsdom
// The unread counts hooks against a stand-in server, with React Native's AppState a small stand-in
// whose state each test sets.

import { act, cleanup, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeServer } from '../test/fakeServer';
import { LIVE_FALLBACK_POLL_MS, LiveContext } from './live/context';
import { UNREAD_COUNTS_REFRESH_MS, createNotificationsStore } from './notifications';
import { useUnreadCounts, useUnreadCountsUpdates } from './useUnreadCounts';

const app = vi.hoisted(() => ({ state: 'active', listeners: new Set<(next: string) => void>() }));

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

function moveApp(next: 'active' | 'inactive' | 'background') {
  app.state = next;
  act(() => {
    for (const listener of app.listeners) listener(next);
  });
}

function setup({ live = false }: { live?: boolean } = {}) {
  const server = fakeServer();
  const store = createNotificationsStore();
  const wrapper = ({ children }: { children: ReactNode }) => createElement(LiveContext.Provider, { value: { client: null, status: live ? 'open' : 'idle' } }, children);
  const hook = renderHook(
    () => {
      useUnreadCountsUpdates(server.api, store);
      return useUnreadCounts(store);
    },
    { wrapper },
  );
  return { ...server, store, hook, counts: () => server.to('/me/unread-counts') };
}

beforeEach(() => {
  app.state = 'active';
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useUnreadCountsUpdates', () => {
  it('fetches the counts at once, and shows them', async () => {
    const { counts, hook } = setup();
    expect(hook.result.current).toBeNull();
    await counts()[0]!.answer(200, { notifications: 3, chat: 0 });
    expect(hook.result.current).toEqual({ notifications: 3, chat: 0 });
  });

  it('checks every minute while the app is in the foreground, and not in the background', async () => {
    const { counts } = setup();
    await counts()[0]!.answer(200, { notifications: 3, chat: 0 });
    act(() => vi.advanceTimersByTime(UNREAD_COUNTS_REFRESH_MS));
    expect(counts()).toHaveLength(2);
    await counts()[1]!.answer(200, { notifications: 3, chat: 0 });
    moveApp('background');
    act(() => vi.advanceTimersByTime(UNREAD_COUNTS_REFRESH_MS));
    expect(counts()).toHaveLength(2);
  });

  it('checks every five minutes instead while the realtime stream is live', async () => {
    const { counts } = setup({ live: true });
    await counts()[0]!.answer(200, { notifications: 0, chat: 0 });
    act(() => vi.advanceTimersByTime(UNREAD_COUNTS_REFRESH_MS));
    expect(counts()).toHaveLength(1);
    act(() => vi.advanceTimersByTime(LIVE_FALLBACK_POLL_MS - UNREAD_COUNTS_REFRESH_MS));
    expect(counts()).toHaveLength(2);
  });

  it('checks, and asks the list to check, when the app comes back to the foreground', async () => {
    const { counts, store } = setup();
    const invalidated = vi.fn();
    store.onInvalidate(invalidated);
    await counts()[0]!.answer(200, { notifications: 3, chat: 0 });
    moveApp('background');
    moveApp('active');
    expect(invalidated).toHaveBeenCalledTimes(1);
    expect(counts()).toHaveLength(2);
  });

  it('doesn’t check when the app was only inactive, such as behind the app switcher or a system alert', async () => {
    const { counts, store } = setup();
    const invalidated = vi.fn();
    store.onInvalidate(invalidated);
    await counts()[0]!.answer(200, { notifications: 3, chat: 0 });
    moveApp('inactive');
    moveApp('active');
    expect(invalidated).not.toHaveBeenCalled();
    expect(counts()).toHaveLength(1);
  });

  it('checks when the app comes back from the background by way of inactive', async () => {
    const { store } = setup();
    const invalidated = vi.fn();
    store.onInvalidate(invalidated);
    moveApp('background');
    moveApp('inactive');
    moveApp('active');
    expect(invalidated).toHaveBeenCalledTimes(1);
  });

  it('checks when notifications are invalidated, cancelling a check already on its way', async () => {
    const { counts, store, hook } = setup();
    act(() => store.invalidate());
    expect(counts()[0]!.signal.aborted).toBe(true);
    await counts()[1]!.answer(200, { notifications: 5, chat: 0 });
    expect(hook.result.current).toEqual({ notifications: 5, chat: 0 });
  });

  it('keeps the counts it has when a check fails', async () => {
    const { counts, store, hook } = setup();
    await counts()[0]!.answer(200, { notifications: 3, chat: 0 });
    act(() => store.invalidate());
    await counts()[1]!.answer(503);
    expect(hook.result.current).toEqual({ notifications: 3, chat: 0 });
  });

  it('forgets the counts when it goes, as on signing out', async () => {
    const { counts, store, hook } = setup();
    await counts()[0]!.answer(200, { notifications: 3, chat: 0 });
    hook.unmount();
    expect(store.counts()).toBeNull();
    act(() => vi.advanceTimersByTime(UNREAD_COUNTS_REFRESH_MS));
    expect(counts()).toHaveLength(1);
  });
});
