// @vitest-environment jsdom
// Presence for screens (Betelgeuse): who is active, and the watch a screen makes of the people it
// shows while it's focused, with Expo Router's focus effect a small stand-in each test moves.

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPresenceStore, createPresenceWatch } from './presence';
import { useActivePeople, usePresenceWatch } from './useChatPresence';

const focus = vi.hoisted(() => ({ focused: true, screens: new Set<(focused: boolean) => void>() }));

vi.mock('expo-router', async () => {
  const React = await import('react');
  return {
    useIsFocused() {
      const [isFocused, setFocused] = React.useState(focus.focused);
      React.useEffect(() => {
        const listener = (next: boolean) => setFocused(next);
        focus.screens.add(listener);
        return () => {
          focus.screens.delete(listener);
        };
      }, []);
      return isFocused;
    },
  };
});

function setFocused(next: boolean) {
  focus.focused = next;
  act(() => {
    for (const listener of [...focus.screens]) listener(next);
  });
}

afterEach(() => {
  cleanup();
  focus.focused = true;
});

describe('useActivePeople', () => {
  it('follows who is active', () => {
    const store = createPresenceStore();
    const hook = renderHook(() => useActivePeople(store));
    expect(hook.result.current.size).toBe(0);
    act(() => store.changed('u-ada', true));
    expect(hook.result.current.has('u-ada')).toBe(true);
  });
});

describe('usePresenceWatch', () => {
  function setup(userIds: readonly string[]) {
    const watch = createPresenceWatch();
    watch.set('chat-list', ['u-zed']);
    const hook = renderHook(({ people }: { people: readonly string[] }) => usePresenceWatch('people:k-1', people, watch), { initialProps: { people: userIds } });
    return { watch, hook };
  }

  it('watches the people the screen shows while it’s focused, ahead of screens before it', () => {
    const { watch, hook } = setup(['u-ada', 'u-bo']);
    expect(watch.userIds()).toEqual(['u-ada', 'u-bo', 'u-zed']);
    hook.rerender({ people: ['u-cy'] });
    expect(watch.userIds()).toEqual(['u-cy', 'u-zed']);
  });

  it('lets go while another screen is over it, and when it closes', () => {
    const { watch, hook } = setup(['u-ada']);
    setFocused(false);
    expect(watch.userIds()).toEqual(['u-zed']);
    setFocused(true);
    expect(watch.userIds()).toEqual(['u-ada', 'u-zed']);
    hook.unmount();
    expect(watch.userIds()).toEqual(['u-zed']);
  });
});
