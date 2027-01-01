// Two small hooks the chat blocks need. Shared versions are on their way to `apps/web/src/ui/`
// (`useNow` with the notification blocks, `useMediaQuery` with the tab bar); once both are on
// `develop`, these can give way to them.

import {useCallback, useEffect, useState, useSyncExternalStore} from 'react';

/** The current time, updated every minute, so "Today" becomes "Yesterday" while a chat is open. */
export function useNow(intervalMs = 60_000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

const COARSE_POINTER = '(pointer: coarse)';

/**
 * Whether the main pointer is a finger (a phone or tablet), kept up to date. Without
 * `matchMedia` (as in jsdom) it answers false: desktop behaviour.
 */
export function useCoarsePointer(): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    if (typeof window.matchMedia !== 'function') return () => {};
    const list = window.matchMedia(COARSE_POINTER);
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, []);
  return useSyncExternalStore(subscribe, () =>
    typeof window.matchMedia === 'function' ? window.matchMedia(COARSE_POINTER).matches : false
  );
}
