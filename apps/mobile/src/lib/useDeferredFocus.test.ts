// @vitest-environment jsdom
// useDeferredFocus with React Native's AccessibilityInfo as a stand-in: screen reader focus moves
// only once the render that removed the pressed button has landed, and a short while after it.

import { act, cleanup, renderHook } from '@testing-library/react';
import type { HostInstance } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FOCUS_AFTER_CHANGE_MS, useDeferredFocus } from './useDeferredFocus';

const native = vi.hoisted(() => ({ sendAccessibilityEvent: vi.fn() }));

vi.mock('react-native', () => ({
  AccessibilityInfo: { sendAccessibilityEvent: native.sendAccessibilityEvent },
}));

const searchField = { current: { name: 'search field' } as unknown as HostInstance };

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  native.sendAccessibilityEvent.mockReset();
});

describe('useDeferredFocus', () => {
  it('moves screen reader focus to the target a moment after it’s asked, not in the same render', () => {
    const { result } = renderHook(() => useDeferredFocus(searchField));
    expect(native.sendAccessibilityEvent).not.toHaveBeenCalled();

    act(() => result.current());
    expect(native.sendAccessibilityEvent).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(FOCUS_AFTER_CHANGE_MS - 1));
    expect(native.sendAccessibilityEvent).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(1));
    expect(native.sendAccessibilityEvent).toHaveBeenCalledExactlyOnceWith(searchField.current, 'focus');
  });

  it('moves it once for asks in quick succession, and again for a later one', () => {
    const { result } = renderHook(() => useDeferredFocus(searchField));
    act(() => result.current());
    act(() => vi.advanceTimersByTime(FOCUS_AFTER_CHANGE_MS / 2));
    act(() => result.current());
    act(() => vi.advanceTimersByTime(FOCUS_AFTER_CHANGE_MS));
    expect(native.sendAccessibilityEvent).toHaveBeenCalledTimes(1);

    act(() => result.current());
    act(() => vi.advanceTimersByTime(FOCUS_AFTER_CHANGE_MS));
    expect(native.sendAccessibilityEvent).toHaveBeenCalledTimes(2);
  });

  it('does nothing once the screen has gone, or without a target', () => {
    const gone = renderHook(() => useDeferredFocus(searchField));
    act(() => gone.result.current());
    gone.unmount();

    const missing = renderHook(() => useDeferredFocus({ current: null }));
    act(() => missing.result.current());

    act(() => vi.advanceTimersByTime(FOCUS_AFTER_CHANGE_MS));
    expect(native.sendAccessibilityEvent).not.toHaveBeenCalled();
  });
});
