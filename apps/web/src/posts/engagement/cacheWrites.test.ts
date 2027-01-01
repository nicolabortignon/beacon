import {
  type InfiniteData,
  InfiniteQueryObserver,
  onlineManager,
  QueryObserver
} from '@tanstack/react-query';
import {describe, expect, it} from 'vitest';
import {createQueryClient} from '../../lib/queryClient';
import {writeOverFetches} from './cacheWrites';

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return {promise, resolve};
}

/** Lets fetches that have been answered land. */
const settle = () => new Promise(resolve => setTimeout(resolve, 10));

type Pages = InfiniteData<string[], number>;

describe('writeOverFetches', () => {
  it('cancels a refetch on its way, so its answer can’t overwrite the write', async () => {
    const queryClient = createQueryClient();
    const answer = deferred<string>();
    queryClient.setQueryData(['thing'], 'old');
    const observer = new QueryObserver(queryClient, {
      queryKey: ['thing'],
      queryFn: () => answer.promise,
      staleTime: Infinity
    });
    const unsubscribe = observer.subscribe(() => {});
    void observer.refetch();
    expect(queryClient.getQueryState(['thing'])?.fetchStatus).toBe('fetching');

    await writeOverFetches(queryClient, [{queryKey: ['thing']}], () =>
      queryClient.setQueryData(['thing'], 'written')
    );
    answer.resolve('stale');
    await settle();

    expect(queryClient.getQueryData(['thing'])).toBe('written');
    expect(queryClient.getQueryState(['thing'])?.fetchStatus).toBe('idle');
    unsubscribe();
  });

  it('asks again after the write, when told to, for a refetch it cancelled', async () => {
    const queryClient = createQueryClient();
    const answers = [deferred<string>(), deferred<string>()];
    let call = 0;
    queryClient.setQueryData(['thing'], 'old');
    const observer = new QueryObserver(queryClient, {
      queryKey: ['thing'],
      queryFn: () => answers[call++]!.promise,
      staleTime: Infinity
    });
    const unsubscribe = observer.subscribe(() => {});
    void observer.refetch();

    await writeOverFetches(
      queryClient,
      [{queryKey: ['thing']}],
      () => queryClient.setQueryData(['thing'], 'written'),
      {redoRefetches: true}
    );
    expect(queryClient.getQueryData(['thing'])).toBe('written');
    expect(call).toBe(2);
    answers[0]!.resolve('read before the write');
    answers[1]!.resolve('read after it');
    await settle();

    expect(queryClient.getQueryData(['thing'])).toBe('read after it');
    unsubscribe();
  });

  it('starts a further page again after the write, from the data as written', async () => {
    const queryClient = createQueryClient();
    const pages: Record<number, string[]> = {0: ['a', 'b'], 1: ['c']};
    const slow = deferred<string[]>();
    let calls = 0;
    const observer = new InfiniteQueryObserver<string[], Error, Pages, string[], number>(
      queryClient,
      {
        queryKey: ['pages'],
        queryFn: ({pageParam}) => {
          calls += 1;
          // The first try at the second page is slow; the one after the write isn't.
          return pageParam === 1 && calls === 2 ? slow.promise : Promise.resolve(pages[pageParam]!);
        },
        initialPageParam: 0,
        getNextPageParam: (_last, all) => (all.length < 2 ? all.length : undefined),
        staleTime: Infinity
      }
    );
    const unsubscribe = observer.subscribe(() => {});
    await observer.refetch();
    void observer.fetchNextPage();

    await writeOverFetches(queryClient, [{queryKey: ['pages']}], () =>
      queryClient.setQueryData<Pages>(['pages'], data => ({
        ...data!,
        pages: [['a', 'b', 'mine']]
      }))
    );
    slow.resolve(['stale']);
    await settle();

    expect(queryClient.getQueryData<Pages>(['pages'])?.pages).toEqual([['a', 'b', 'mine'], ['c']]);
    unsubscribe();
  });

  it('starts a further page again once back online, when it was waiting for the network', async () => {
    const queryClient = createQueryClient();
    // Mounted, as the app's is, so it hears when the browser is back online.
    queryClient.mount();
    const pages: Record<number, string[]> = {0: ['a', 'b'], 1: ['c']};
    const observer = new InfiniteQueryObserver<string[], Error, Pages, string[], number>(
      queryClient,
      {
        queryKey: ['offline'],
        queryFn: ({pageParam}) => Promise.resolve(pages[pageParam]!),
        initialPageParam: 0,
        getNextPageParam: (_last, all) => (all.length < 2 ? all.length : undefined),
        staleTime: Infinity
      }
    );
    const unsubscribe = observer.subscribe(() => {});
    await observer.refetch();
    onlineManager.setOnline(false);
    try {
      void observer.fetchNextPage();
      expect(queryClient.getQueryState(['offline'])?.fetchStatus).toBe('paused');

      await writeOverFetches(queryClient, [{queryKey: ['offline']}], () =>
        queryClient.setQueryData<Pages>(['offline'], data => ({
          ...data!,
          pages: [['a', 'b', 'mine']]
        }))
      );
      onlineManager.setOnline(true);
      await settle();

      expect(queryClient.getQueryData<Pages>(['offline'])?.pages).toEqual([
        ['a', 'b', 'mine'],
        ['c']
      ]);
    } finally {
      onlineManager.setOnline(true);
      unsubscribe();
      queryClient.unmount();
    }
  });

  it('starts a first load again, since there was nothing to write over', async () => {
    const queryClient = createQueryClient();
    const slow = deferred<string>();
    let calls = 0;
    const observer = new QueryObserver(queryClient, {
      queryKey: ['first'],
      queryFn: () => {
        calls += 1;
        return calls === 1 ? slow.promise : Promise.resolve('loaded');
      }
    });
    const unsubscribe = observer.subscribe(() => {});
    expect(queryClient.getQueryState(['first'])?.fetchStatus).toBe('fetching');

    await writeOverFetches(queryClient, [{queryKey: ['first']}], () => {});
    await settle();

    expect(queryClient.getQueryData(['first'])).toBe('loaded');
    unsubscribe();
  });

  it('writes in the order it was asked to', async () => {
    const queryClient = createQueryClient();
    const slow = deferred<string>();
    queryClient.setQueryData(['order'], 'old');
    const observer = new QueryObserver(queryClient, {
      queryKey: ['order'],
      queryFn: () => slow.promise,
      staleTime: Infinity
    });
    const unsubscribe = observer.subscribe(() => {});
    void observer.refetch();

    const first = writeOverFetches(queryClient, [{queryKey: ['order']}], () =>
      queryClient.setQueryData(['order'], 'first')
    );
    const second = writeOverFetches(queryClient, [{queryKey: ['other']}], () =>
      queryClient.setQueryData(['order'], 'second')
    );
    await Promise.all([first, second]);

    expect(queryClient.getQueryData(['order'])).toBe('second');
    unsubscribe();
  });
});
