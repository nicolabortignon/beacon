// @vitest-environment jsdom
// The keyboard's height for bars docked at the bottom (and the toasts above them), with React
// Native's Keyboard as a stand-in: followed on iOS, where the bar rides on the keyboard; always 0 on
// Android, which resizes the window instead.

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useKeyboardHeight } from './useKeyboardVisible';

const native = vi.hoisted(() => {
  const listeners = new Map<string, (event: { endCoordinates: { height: number } }) => void>();
  return {
    platform: { OS: 'ios' },
    listeners,
    emit: (name: string, height = 0) => listeners.get(name)?.({ endCoordinates: { height } }),
  };
});

vi.mock('react-native', () => ({
  Platform: native.platform,
  Keyboard: {
    addListener: (name: string, listener: (event: { endCoordinates: { height: number } }) => void) => {
      native.listeners.set(name, listener);
      return { remove: () => native.listeners.delete(name) };
    },
  },
}));

afterEach(() => {
  cleanup();
  native.listeners.clear();
  native.platform.OS = 'ios';
});

describe('useKeyboardHeight', () => {
  it('follows the keyboard on iOS as it comes up, changes height and goes down', () => {
    const { result } = renderHook(() => useKeyboardHeight());
    expect(result.current).toBe(0);
    act(() => native.emit('keyboardWillShow', 336));
    expect(result.current).toBe(336);
    act(() => native.emit('keyboardWillShow', 380));
    expect(result.current).toBe(380);
    act(() => native.emit('keyboardWillHide'));
    expect(result.current).toBe(0);
  });

  it('stops listening once unmounted', () => {
    const { unmount } = renderHook(() => useKeyboardHeight());
    unmount();
    expect(native.listeners.size).toBe(0);
  });

  it('stays 0 on Android, which makes room for the keyboard itself', () => {
    native.platform.OS = 'android';
    const { result } = renderHook(() => useKeyboardHeight());
    expect(native.listeners.size).toBe(0);
    expect(result.current).toBe(0);
  });
});
