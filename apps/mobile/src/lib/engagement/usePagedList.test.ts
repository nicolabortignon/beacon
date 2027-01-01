// @vitest-environment jsdom
// usePagedList against a stand-in loader whose requests each test answers when it chooses.

import type { Page } from '@beacon/core';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiResult } from '../api';
import { usePagedList } from './usePagedList';

interface Request {
  readonly cursor: string | null;
  answer(result: ApiResult<Page<string>>): Promise<void>;
}

function loader() {
  const requests: Request[] = [];
  const load = vi.fn(
    (cursor: string | null, signal: AbortSignal) =>
      new Promise<ApiResult<Page<string>>>((resolve) => {
        signal.addEventListener('abort', () => resolve({ ok: false, error: { kind: 'aborted' } }));
        requests.push({ cursor, answer: (result) => act(async () => resolve(result)) });
      }),
  );
  return { load, requests };
}

const page = (items: string[], nextCursor: string | null = null): ApiResult<Page<string>> => ({ ok: true, data: { items, nextCursor } });

afterEach(cleanup);

describe('usePagedList', () => {
  it('loads the first page, then the next one at the end of the list', async () => {
    const { load, requests } = loader();
    const { result } = renderHook(() => usePagedList(load, (item: string) => item));
    expect(result.current.state.status).toBe('loading');
    await requests[0]!.answer(page(['ada', 'grace'], 'next'));
    act(() => result.current.loadMore());
    expect(requests[1]!.cursor).toBe('next');
    await requests[1]!.answer(page(['grace', 'katherine']));
    expect(result.current.state.items).toEqual(['ada', 'grace', 'katherine']);
    // No more pages.
    act(() => result.current.loadMore());
    expect(requests).toHaveLength(2);
  });

  it('starts again when the loader changes, ignoring the old answer', async () => {
    const first = loader();
    const second = loader();
    const { result, rerender } = renderHook((props: { load: typeof first.load }) => usePagedList(props.load, (item: string) => item), { initialProps: { load: first.load } });
    rerender({ load: second.load });
    await first.requests[0]!.answer(page(['stale']));
    await second.requests[0]!.answer(page(['fresh']));
    expect(result.current.state.items).toEqual(['fresh']);
  });

  it('keeps the rows when a refresh fails, and tries again', async () => {
    const { load, requests } = loader();
    const { result } = renderHook(() => usePagedList(load, (item: string) => item));
    await requests[0]!.answer(page(['ada']));
    act(() => result.current.refresh());
    await requests[1]!.answer({ ok: false, error: { kind: 'network' } });
    expect(result.current.state).toMatchObject({ items: ['ada'], status: 'error' });
    act(() => result.current.retry());
    await requests[2]!.answer(page(['ada', 'grace']));
    expect(result.current.state).toMatchObject({ items: ['ada', 'grace'], status: 'done' });
  });
});
