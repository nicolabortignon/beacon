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
    expect(result.current.departments).toBeNull();
    expect(result.current.locations).toBeNull();
    expect(result.current.loading).toBe(true);
    expect(result.current.failure).toBeNull();
    expect(requests.map((r) => r.filters)).toEqual([{}]);
    await requests[0]!.answer(facets('Engines', 'London'));
    expect(result.current.departments).toEqual([{ value: 'Engines', count: 2 }]);
    expect(result.current.locations).toEqual([{ value: 'London', count: 3 }]);
  });

  it('drops the choices that depend on the filter changed, and never shows an older answer', async () => {
    const { load, requests } = loader();
    const { result, rerender } = renderHook(({ filters }) => useDirectoryFacets(load, filters), {
      initialProps: { filters: {} as DirectoryFilters },
    });
    await requests[0]!.answer(facets('Engines', 'London'));

    // Every location in the organisation isn't what Engines offers: until its own arrive, none.
    rerender({ filters: { department: 'Engines' } });
    expect(result.current.locations).toBeNull();
    expect(result.current.loading).toBe(true);
    rerender({ filters: { department: 'Research' } });
    expect(requests[1]!.signal.aborted).toBe(true);
    expect(result.current.locations).toBeNull();

    await requests[1]!.answer(facets('Engines', 'Paris'));
    expect(result.current.locations).toBeNull();
    await requests[2]!.answer(facets('Research', 'Lisbon'));
    expect(result.current.locations).toEqual([{ value: 'Lisbon', count: 3 }]);
    expect(result.current.loading).toBe(false);
  });

  it('keeps the list that doesn’t depend on the filter changed while the new choices load', async () => {
    const { load, requests } = loader();
    const { result, rerender } = renderHook(({ filters }) => useDirectoryFacets(load, filters), {
      initialProps: { filters: {} as DirectoryFilters },
    });
    await requests[0]!.answer(facets('Engines', 'London'));

    // The departments depend only on the location, so choosing a department keeps them.
    rerender({ filters: { department: 'Engines' } });
    expect(result.current.loading).toBe(true);
    expect(result.current.departments).toEqual([{ value: 'Engines', count: 2 }]);
    expect(result.current.locations).toBeNull();
    await requests[1]!.answer(facets('Engines', 'Paris'));

    // And the locations only on the department, matched whatever its case.
    rerender({ filters: { department: 'engines', location: 'Paris' } });
    expect(result.current.loading).toBe(true);
    expect(result.current.departments).toBeNull();
    expect(result.current.locations).toEqual([{ value: 'Paris', count: 3 }]);
    await requests[2]!.answer(facets('Engines', 'Paris'));
    expect(result.current.departments).toEqual([{ value: 'Engines', count: 2 }]);

    // Both changed: nothing to keep.
    rerender({ filters: { department: 'Research', location: 'Lisbon' } });
    expect(result.current.departments).toBeNull();
    expect(result.current.locations).toBeNull();
  });

  it('keeps no list once the new choices can’t be loaded', async () => {
    const { load, requests } = loader();
    const { result, rerender } = renderHook(({ filters }) => useDirectoryFacets(load, filters), {
      initialProps: { filters: {} as DirectoryFilters },
    });
    await requests[0]!.answer(facets('Engines', 'London'));
    rerender({ filters: { department: 'Engines' } });
    await requests[1]!.answer({ ok: false, error: { kind: 'network' } });

    expect(result.current.failure).not.toBeNull();
    expect(result.current.departments).toBeNull();
    expect(result.current.locations).toBeNull();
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
    expect(result.current.departments).toEqual([{ value: 'Engines', count: 2 }]);
  });

  it('says when the choices can’t be loaded, offering none, and asks again on reload', async () => {
    const { load, requests } = loader();
    const { result } = renderHook(() => useDirectoryFacets(load, { department: 'Engines' }));
    await requests[0]!.answer({ ok: false, error: { kind: 'network' } });
    expect(result.current.departments).toBeNull();
    expect(result.current.locations).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(result.current.failure?.error).toEqual({ kind: 'network' });
    const firstAttempt = result.current.failure?.attempt;

    // Trying again keeps saying so until the answer comes, and a second failure is a new one.
    act(() => result.current.reload());
    expect(requests[1]!.filters).toEqual({ department: 'Engines' });
    expect(result.current.loading).toBe(true);
    expect(result.current.failure?.error).toEqual({ kind: 'network' });
    await requests[1]!.answer({ ok: false, error: { kind: 'timeout' } });
    expect(result.current.loading).toBe(false);
    expect(result.current.failure?.error).toEqual({ kind: 'timeout' });
    expect(result.current.failure?.attempt).not.toBe(firstAttempt);

    act(() => result.current.reload());
    await requests[2]!.answer(facets('Engines', 'Paris'));
    expect(result.current.failure).toBeNull();
    expect(result.current.locations).toEqual([{ value: 'Paris', count: 3 }]);
  });

  it('forgets a failure once the filters change', async () => {
    const { load, requests } = loader();
    const { result, rerender } = renderHook(({ filters }) => useDirectoryFacets(load, filters), {
      initialProps: { filters: {} as DirectoryFilters },
    });
    await requests[0]!.answer(facets('Engines', 'London'));
    rerender({ filters: { department: 'Engines' } });
    await requests[1]!.answer({ ok: false, error: { kind: 'network' } });
    expect(result.current.failure).not.toBeNull();

    rerender({ filters: {} });
    expect(result.current.failure).toBeNull();
    expect(result.current.departments).toEqual([{ value: 'Engines', count: 2 }]);

    // Chosen again, they're asked for again, without the old failure.
    rerender({ filters: { department: 'Engines' } });
    expect(requests).toHaveLength(3);
    expect(result.current.failure).toBeNull();
    expect(result.current.loading).toBe(true);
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
