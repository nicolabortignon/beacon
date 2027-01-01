import {act} from '@testing-library/react';
import {vi} from 'vitest';

type Listener = (event: MediaQueryListEvent) => void;

/** `(min-width: …)` queries in px or rem (16px), as S2's breakpoints write them. */
function minWidthOf(query: string): number | null {
  const match = /\(min-width:\s*([\d.]+)(px|rem)\)/.exec(query);
  if (!match) return null;
  return Number(match[1]) * (match[2] === 'rem' ? 16 : 1);
}

/**
 * Gives the test a screen `width` pixels wide. Without this, jsdom answers media queries for a
 * 1024px-wide window, so the app lays itself out as on a wide screen. Min-width queries follow the
 * width; any other query (S2's pointer and colour-scheme checks) doesn't match. `resize` changes
 * the width and tells every listening query, as a browser does. Vitest removes the stub after each
 * test.
 */
export function setScreenWidth(width: number) {
  let current = width;
  const listeners = new Map<string, Set<Listener>>();
  const matches = (query: string) => {
    const minWidth = minWidthOf(query);
    return minWidth !== null && current >= minWidth;
  };

  vi.stubGlobal('matchMedia', (query: string): MediaQueryList => {
    const forQuery = listeners.get(query) ?? new Set<Listener>();
    listeners.set(query, forQuery);
    return {
      media: query,
      get matches() {
        return matches(query);
      },
      onchange: null,
      addEventListener: (_type: string, listener: Listener) => forQuery.add(listener),
      removeEventListener: (_type: string, listener: Listener) => forQuery.delete(listener),
      addListener: (listener: Listener) => forQuery.add(listener),
      removeListener: (listener: Listener) => forQuery.delete(listener),
      dispatchEvent: () => false
    } as unknown as MediaQueryList;
  });

  return {
    resize(next: number) {
      current = next;
      act(() => {
        for (const [query, forQuery] of listeners) {
          const event = {matches: matches(query), media: query} as MediaQueryListEvent;
          for (const listener of forQuery) listener(event);
        }
      });
    }
  };
}
