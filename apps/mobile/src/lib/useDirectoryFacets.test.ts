// @vitest-environment jsdom
// useDirectoryFacets against a stand-in loader whose requests each test answers when it chooses.

import type { DirectoryFacets, DirectoryFilters } from '@beacon/core';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiResult } from './api';
import { useDirectoryFacets } from './useDirectoryFacets';

interface Request {
  readonly filters: DirectoryFilters;
  readonly signal: AbortSignal;
  answer(result: ApiResult<DirectoryFacets>): Promise<void>;
}

function loader() {
  const requests: Request[] = [];
  const load = vi.fn(
    (filters: DirectoryFilters, signal: AbortSignal) =>
      new Promise<ApiResult<DirectoryFacets>>((resolve) => {
        signal.addEventListener('abort', () => resolve({ ok: false, error: { kind: 'aborted' } }));
        requests.push({ filters, signal, answer: (result) => act(async () => resolve(result)) });
      }),
  );
  return { load, requests };
}

const facets = (department: string, location: string): ApiResult<DirectoryFacets> => ({
  ok: true,
  data: { departments: [{ value: department, count: 2 }], locations: [{ value: location, count: 3 }] },
});

afterEach(cleanup);

describe('useDirectoryFacets', () => {
  it('loads the choices for the filters in use', async () => {
    const { load, requests } = loader();
    const { result } = renderHook(() => useDirectoryFacets(load, {}));
    expect(result.current.facets).toBeNull();
    expect(requests.map((r) => r.filters)).toEqual([{}]);
    await requests[0]!.answer(facets('Engines', 'London'));
    expect(result.current.facets?.departments).toEqual([{ value: 'Engines', count: 2 }]);
  });

  it('keeps the last choices while new filters load, and never shows an older answer', async () => {
    const { load, requests } = loader();
    const { result, rerender } = renderHook(({ filters }) => useDirectoryFacets(load, filters), {
      initialProps: { filters: {} as DirectoryFilters },
    });
    await requests[0]!.answer(facets('Engines', 'London'));

    rerender({ filters: { department: 'Engines' } });
    rerender({ filters: { department: 'Research' } });
    expect(requests[1]!.signal.aborted).toBe(true);
    expect(result.current.facets?.locations).toEqual([{ value: 'London', count: 3 }]);

    await requests[1]!.answer(facets('Engines', 'Paris'));
    await requests[2]!.answer(facets('Research', 'Lisbon'));
    expect(result.current.facets?.locations).toEqual([{ value: 'Lisbon', count: 3 }]);
  });

  it('reuses the choices already loaded for filters chosen again', async () => {
    const { load, requests } = loader();
    const { result, rerender } = renderHook(({ filters }) => useDirectoryFacets(load, filters), {
      initialProps: { filters: {} as DirectoryFilters },
    });
    await requests[0]!.answer(facets('Engines', 'London'));
    rerender({ filters: { location: 'London' } });
    await requests[1]!.answer(facets('Engines', 'London'));

    rerender({ filters: {} });
    expect(load).toHaveBeenCalledTimes(2);
    expect(result.current.facets?.departments).toEqual([{ value: 'Engines', count: 2 }]);
  });

  it('keeps the choices it has when loading fails, and asks again on reload', async () => {
    const { load, requests } = loader();
    const { result, rerender } = renderHook(({ filters }) => useDirectoryFacets(load, filters), {
      initialProps: { filters: {} as DirectoryFilters },
    });
    await requests[0]!.answer(facets('Engines', 'London'));
    rerender({ filters: { department: 'Engines' } });
    await requests[1]!.answer({ ok: false, error: { kind: 'network' } });
    expect(result.current.facets?.departments).toEqual([{ value: 'Engines', count: 2 }]);

    act(() => result.current.reload());
    expect(requests[2]!.filters).toEqual({ department: 'Engines' });
    await requests[2]!.answer(facets('Engines', 'Paris'));
    expect(result.current.facets?.locations).toEqual([{ value: 'Paris', count: 3 }]);
  });

  it('forgets the choices loaded before a reload', async () => {
    const { load, requests } = loader();
    const { result, rerender } = renderHook(({ filters }) => useDirectoryFacets(load, filters), {
      initialProps: { filters: {} as DirectoryFilters },
    });
    await requests[0]!.answer(facets('Engines', 'London'));
    act(() => result.current.reload());
    await requests[1]!.answer(facets('Engines', 'Paris'));
    rerender({ filters: { location: 'Paris' } });
    await requests[2]!.answer(facets('Engines', 'Paris'));

    rerender({ filters: {} });
    expect(load).toHaveBeenCalledTimes(3);
  });
});
