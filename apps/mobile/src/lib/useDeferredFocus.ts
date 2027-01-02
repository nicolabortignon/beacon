import { useCallback, useEffect, useState, type RefObject } from 'react';
import { AccessibilityInfo, type HostInstance } from 'react-native';

/** Long enough for the render that removes a button to land before focus moves. */
export const FOCUS_AFTER_CHANGE_MS = 100;

/**
 * Screen readers' focus on `target`, for actions that remove the button they were on (Clear
 * filters). Sent in the same commit that unmounts the focused button, the focus event can lose to
 * iOS's own recovery, which puts VoiceOver elsewhere; so it waits for that commit (an effect), then a
 * moment more for the native views to go, as the kit's Picker waits for its tray to go before
 * focusing its button. Asking again before then moves focus once; nothing happens once the screen
 * has gone. Keyboard focus stays where it is, so the keyboard doesn't come up.
 */
export function useDeferredFocus(target: RefObject<HostInstance | null>): () => void {
  // Counts the asks, so each one moves focus after the render it's part of.
  const [asks, setAsks] = useState(0);
  useEffect(() => {
    if (asks === 0) return;
    const timer = setTimeout(() => {
      const node = target.current;
      if (node !== null) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
    }, FOCUS_AFTER_CHANGE_MS);
    return () => clearTimeout(timer);
  }, [asks, target]);
  return useCallback(() => setAsks((count) => count + 1), []);
}
