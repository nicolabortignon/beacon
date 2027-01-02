// @vitest-environment jsdom
// Toasts above a bar docked at the bottom of a screen (the chat composer), with stand-ins for React
// Native's Keyboard, Expo Router's focus and the kit's useToastBottomInset: the bar's measured
// height, plus on iOS the keyboard it rides on, while the screen is on show.

import { act, cleanup, renderHook } from '@testing-library/react';
import type { LayoutChangeEvent } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useDockedToastInset } from './useDockedToastInset';

const env = vi.hoisted(() => {
  const listeners = new Map<string, (event: { endCoordinates: { height: number } }) => void>();
  return {
    platform: { OS: 'ios' },
    focused: true,
    listeners,
    keyboard: (name: string, height = 0) => listeners.get(name)?.({ endCoordinates: { height } }),
    inset: vi.fn<(height: number | null) => void>(),
  };
});

vi.mock('react-native', () => ({
  Platform: env.platform,
  Keyboard: {
    addListener: (name: string, listener: (event: { endCoordinates: { height: number } }) => void) => {
      env.listeners.set(name, listener);
      return { remove: () => env.listeners.delete(name) };
    },
  },
}));

vi.mock('expo-router', () => ({ useIsFocused: () => env.focused }));

vi.mock('@beacon/ui-native', () => ({ useToastBottomInset: env.inset }));

const layout = (height: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height } } }) as LayoutChangeEvent;
const lastInset = () => env.inset.mock.lastCall?.[0];

afterEach(() => {
  cleanup();
  env.listeners.clear();
  env.platform.OS = 'ios';
  env.focused = true;
  env.inset.mockClear();
});

describe('useDockedToastInset', () => {
  it('asks for nothing until the bar has been measured', () => {
    renderHook(() => useDockedToastInset());
    expect(lastInset()).toBeNull();
  });

  it('keeps toasts above the bar, at its measured height as it grows', () => {
    const { result } = renderHook(() => useDockedToastInset());
    act(() => result.current(layout(90)));
    expect(lastInset()).toBe(90);
    act(() => result.current(layout(142)));
    expect(lastInset()).toBe(142);
  });

  it('adds the keyboard the bar rides on, on iOS', () => {
    const { result } = renderHook(() => useDockedToastInset());
    act(() => result.current(layout(90)));
    act(() => env.keyboard('keyboardWillShow', 336));
    // The bar loses its home-indicator padding above the keyboard, and is measured again.
    act(() => result.current(layout(56)));
    expect(lastInset()).toBe(392);
    act(() => env.keyboard('keyboardWillHide'));
    act(() => result.current(layout(90)));
    expect(lastInset()).toBe(90);
  });

  it('uses the bar’s height alone on Android, which resizes the window for the keyboard', () => {
    env.platform.OS = 'android';
    const { result } = renderHook(() => useDockedToastInset());
    act(() => result.current(layout(72)));
    expect(lastInset()).toBe(72);
  });

  it('stands down while another screen covers this one', () => {
    env.focused = false;
    const { result } = renderHook(() => useDockedToastInset());
    act(() => result.current(layout(90)));
    expect(lastInset()).toBeNull();
  });

  it('keeps the same handler across renders', () => {
    const { result, rerender } = renderHook(() => useDockedToastInset());
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });
});
