// @vitest-environment jsdom
// The view-reporting hooks with stand-ins for React Native's AppState, Expo Router's focus effect,
// the session and the API call: lists feed the app's reporter what's on screen, it reports after a
// second, and stops counting while the screen is covered or the app is in the background.

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reportPostViews } from '../engagementApi';
import { usePostViewability, useReportOpened, viewReporter } from './useViewReporting';

const env = vi.hoisted(() => ({
  appState: new Set<(state: string) => void>(),
  focus: new Set<(focused: boolean) => void>(),
  server: 'https://one.example.com',
}));

vi.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: (_type: string, listener: (state: string) => void) => {
      env.appState.add(listener);
      return { remove: () => env.appState.delete(listener) };
    },
  },
}));

vi.mock('expo-router', async () => {
  const React = await import('react');
  return {
    useFocusEffect(effect: () => undefined | (() => void)) {
      const [focused, setFocused] = React.useState(true);
      React.useEffect(() => {
        env.focus.add(setFocused);
        return () => {
          env.focus.delete(setFocused);
        };
      }, []);
      React.useEffect(() => (focused ? effect() : undefined), [effect, focused]);
    },
  };
});

vi.mock('../session', () => ({
  useApi: () => ({ baseUrl: env.server, authenticated: true }),
  useSession: () => ({ user: { id: 'u-me' } }),
}));

vi.mock('../engagementApi', () => ({ reportPostViews: vi.fn(async () => ({ ok: true, data: undefined })) }));

interface Row {
  readonly post: { readonly id: string; readonly author: { readonly id: string } };
}
const row = (n: number, authorId = 'u-other'): Row => ({ post: { id: `p-${n}`, author: { id: authorId } } });
const postOf = (item: Row) => ({ id: item.post.id, authorId: item.post.author.id });
const token = (item: Row) => ({ item, key: item.post.id, index: 0, isViewable: true });

let test = 0;
beforeEach(() => {
  vi.useFakeTimers();
  // A server per test, so each starts a new session of the app-wide reporter.
  env.server = `https://server-${++test}.example.com`;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const sentIds = () => vi.mocked(reportPostViews).mock.calls.map((call) => call[1]);

describe('usePostViewability', () => {
  it('reports posts at least half on screen for a second, in either of its two measures', async () => {
    const { result } = renderHook(() => usePostViewability(postOf));
    const [half, area] = result.current;
    expect(half!.viewabilityConfig).toEqual({ itemVisiblePercentThreshold: 50 });
    expect(area!.viewabilityConfig).toEqual({ viewAreaCoveragePercentThreshold: 50 });
    act(() => {
      half!.onViewableItemsChanged({ viewableItems: [token(row(1)), token(row(2, 'u-me'))], changed: [] });
      area!.onViewableItemsChanged({ viewableItems: [token(row(3))], changed: [] });
    });
    await vi.advanceTimersByTimeAsync(1_000);
    await act(() => viewReporter.flush());
    expect(sentIds()).toEqual([['p-1', 'p-3']]);
  });

  it('keeps the same pairs for the list’s whole life', () => {
    const { result, rerender } = renderHook(() => usePostViewability(postOf));
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });

  it('stops counting while another screen covers the list, and starts again when it’s back', async () => {
    const { result } = renderHook(() => usePostViewability(postOf));
    act(() => result.current[0]!.onViewableItemsChanged({ viewableItems: [token(row(1))], changed: [] }));
    await vi.advanceTimersByTimeAsync(500);
    act(() => {
      for (const setFocused of env.focus) setFocused(false);
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await act(() => viewReporter.flush());
    expect(sentIds()).toEqual([]);
    act(() => {
      for (const setFocused of env.focus) setFocused(true);
    });
    await vi.advanceTimersByTimeAsync(1_000);
    await act(() => viewReporter.flush());
    expect(sentIds()).toEqual([['p-1']]);
  });

  it('sends what’s waiting when the app goes to the background, and stops counting until it’s back', async () => {
    const { result } = renderHook(() => usePostViewability(postOf));
    act(() => result.current[0]!.onViewableItemsChanged({ viewableItems: [token(row(1))], changed: [] }));
    await vi.advanceTimersByTimeAsync(1_000);
    act(() => result.current[0]!.onViewableItemsChanged({ viewableItems: [token(row(1)), token(row(2))], changed: [] }));
    await act(async () => {
      for (const listener of env.appState) listener('background');
    });
    expect(sentIds()).toEqual([['p-1']]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sentIds()).toEqual([['p-1']]);
    await act(async () => {
      for (const listener of env.appState) listener('active');
    });
    await vi.advanceTimersByTimeAsync(1_000);
    await act(() => viewReporter.flush());
    expect(sentIds()).toEqual([['p-1'], ['p-2']]);
  });
});

describe('useReportOpened', () => {
  it('reports a post once its page has it', async () => {
    type Props = { post: { id: string; authorId: string } | null };
    const { rerender } = renderHook((props: Props) => useReportOpened(props.post), { initialProps: { post: null } as Props });
    rerender({ post: { id: 'p-9', authorId: 'u-other' } });
    await act(() => viewReporter.flush());
    expect(sentIds()).toEqual([['p-9']]);
  });
});
