import {useCallback, useSyncExternalStore} from 'react';

/**
 * Whether the CSS media `query` matches, kept up to date as the screen changes (a window resized,
 * a phone turned). `fallback` answers where the browser has no `matchMedia`, as in jsdom.
 */
export function useMediaQuery(query: string, fallback: boolean): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof window.matchMedia !== 'function') return () => {};
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    [query]
  );
  return useSyncExternalStore(subscribe, () =>
    typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : fallback
  );
}
