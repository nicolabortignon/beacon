import {renderHook} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {announce} from '../ui/announce';
import {useAnnounceResults} from './useAnnounceResults';

// What it says is the announcer's business (see announce.test.ts); here, only what it asks.
vi.mock('../ui/announce', () => ({announce: vi.fn()}));

const words = {none: 'No groups match these filters.', some: (count: number) => `${count} groups`};

interface Props {
  filters: {q?: string};
  count: number | undefined;
  hasMore: boolean;
}

describe('useAnnounceResults', () => {
  beforeEach(() => vi.mocked(announce).mockClear());

  it('says nothing about the list a page opens with, then how many each new filter found', () => {
    const {rerender} = renderHook(
      ({filters, count, hasMore}: Props) => useAnnounceResults(filters, count, hasMore, words),
      {initialProps: {filters: {}, count: undefined, hasMore: false} as Props}
    );
    rerender({filters: {}, count: 12, hasMore: false});
    expect(announce).not.toHaveBeenCalled();

    // Filters change: nothing until the first page arrives.
    rerender({filters: {q: 'des'}, count: undefined, hasMore: false});
    expect(announce).not.toHaveBeenCalled();
    rerender({filters: {q: 'des'}, count: 50, hasMore: true});
    expect(announce).toHaveBeenLastCalledWith('50 groups, and more to show.');
    // The same filters again (another page, a refetch): said once.
    rerender({filters: {q: 'des'}, count: 100, hasMore: false});
    expect(announce).toHaveBeenCalledTimes(1);

    rerender({filters: {q: 'zzz'}, count: 0, hasMore: false});
    expect(announce).toHaveBeenLastCalledWith('No groups match these filters.');
  });
});
