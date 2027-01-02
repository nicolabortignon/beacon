import { useToastBottomInset } from '@beacon/ui-native';
import { useIsFocused } from 'expo-router';
import { useCallback, useState } from 'react';
import type { LayoutChangeEvent } from 'react-native';
import { useKeyboardHeight } from './useKeyboardVisible';

/**
 * Keeps toasts above a bar docked at the bottom of a screen, such as the chat composer, while the
 * screen is on show and the caller is mounted: give what it returns to the `onLayout` of the bar's
 * view. On iOS the bar rides on the keyboard, so toasts clear both; Android makes room for the
 * keyboard by resizing the window.
 */
export function useDockedToastInset(): (event: LayoutChangeEvent) => void {
  const [height, setHeight] = useState<number | null>(null);
  const keyboardHeight = useKeyboardHeight();
  // False under a screen pushed over this one, where the bar can't be seen.
  const focused = useIsFocused();
  useToastBottomInset(focused && height !== null ? height + keyboardHeight : null);
  return useCallback((event: LayoutChangeEvent) => setHeight(event.nativeEvent.layout.height), []);
}
