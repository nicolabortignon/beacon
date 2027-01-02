// @vitest-environment jsdom
// Mention suggestions in the comment bar, against a stand-in directory search.

import type { UserSummary } from '@beacon/core';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listUsers } from '../accountsApi';
import type { ApiClient } from '../api';
import type { Segment } from '../composer/segments';
import { useMentionSuggestions } from './useMentionSuggestions';

vi.mock('../accountsApi', () => ({ listUsers: vi.fn() }));

const api = {} as ApiClient;
const ada: UserSummary = { id: '01890a5d-ac96-774b-bcce-000000000001', displayName: 'Ada Lovelace', jobTitle: null, department: null, photo: null };
const broken: UserSummary = { id: 'not-a-uuid', displayName: 'Ada Broken', jobTitle: null, department: null, photo: null };

const text = (value: string): Segment[] => [{ kind: 'text', text: value }];
const at = (caret: number) => ({ start: caret, end: caret });

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(listUsers).mockResolvedValue({ ok: true, data: { items: [broken, ada], nextCursor: null } });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('useMentionSuggestions', () => {
  it('searches for the @ word at the caret after a pause, offering only people who can be mentioned', async () => {
    const { result } = renderHook(() => useMentionSuggestions(api, text('Thanks @ad'), at(10)));
    expect(result.current.token).toMatchObject({ kind: 'mention', query: 'ad', start: 7 });
    expect(listUsers).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(vi.mocked(listUsers).mock.calls[0]![1]).toEqual({ q: 'ad', limit: 4 });
    expect(result.current.people).toEqual([ada]);
  });

  it('offers nothing for a bare @, a hashtag, or text away from the caret', async () => {
    for (const [segments, caret] of [
      [text('Thanks @'), 8],
      [text('#design'), 7],
      [text('@ada and more'), 13],
    ] as const) {
      const { result } = renderHook(() => useMentionSuggestions(api, segments, at(caret)));
      await act(() => vi.advanceTimersByTimeAsync(500));
      expect(result.current).toEqual({ token: null, people: [] });
    }
    expect(listUsers).not.toHaveBeenCalled();
  });

  it('drops suggestions for a word the person has moved on from', async () => {
    const { result, rerender } = renderHook((props: { segments: Segment[]; caret: number }) => useMentionSuggestions(api, props.segments, at(props.caret)), {
      initialProps: { segments: text('@ad'), caret: 3 },
    });
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(result.current.people).toEqual([ada]);
    rerender({ segments: text('@ada'), caret: 4 });
    expect(result.current.people).toEqual([]);
  });
});
