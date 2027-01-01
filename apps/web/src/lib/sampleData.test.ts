import {CLIENT_HEADER, type SampleDataStatus} from '@beacon/core';
import {QueryObserver} from '@tanstack/react-query';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  addingSampleData,
  failedSampleData,
  noSampleData,
  readySampleData,
  removingSampleData
} from '../test/sampleDataFixtures';
import {json} from '../test/mockApi';
import {createQueryClient} from './queryClient';
import {isSampleDataRunning, sampleDataApi, sampleDataQuery} from './sampleData';

/** Answers each request with the next status (the last one from then on), and keeps them. */
function answerWith(...statuses: SampleDataStatus[]) {
  const requests: Request[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(input instanceof Request ? input : new Request(input, init));
      return json(statuses[Math.min(requests.length, statuses.length) - 1]);
    })
  );
  return requests;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('sampleDataApi', () => {
  it('reads the status, and adds and removes with the client named', async () => {
    const requests = answerWith(noSampleData, addingSampleData(0, 'people'), removingSampleData(0));

    expect(await sampleDataApi.status()).toEqual(noSampleData);
    expect((await sampleDataApi.add({people: 3000})).state).toBe('adding');
    expect((await sampleDataApi.remove()).state).toBe('removing');

    const [status, add, remove] = requests;
    expect(status?.method).toBe('GET');
    expect(new URL(status?.url ?? '').pathname).toBe('/api/v1/admin/sample-data');
    expect(add?.method).toBe('POST');
    expect(new URL(add?.url ?? '').pathname).toBe('/api/v1/admin/sample-data');
    expect(await add?.json()).toEqual({people: 3000});
    expect(add?.headers.get(CLIENT_HEADER)).toBe('web');
    expect(remove?.method).toBe('DELETE');
    expect(new URL(remove?.url ?? '').pathname).toBe('/api/v1/admin/sample-data');
    expect(remove?.headers.get(CLIENT_HEADER)).toBe('web');
  });
});

describe('sampleDataQuery', () => {
  it('counts only adding and removing as running', () => {
    expect(isSampleDataRunning(addingSampleData(10, 'posts'))).toBe(true);
    expect(isSampleDataRunning(removingSampleData(10))).toBe(true);
    expect(isSampleDataRunning(noSampleData)).toBe(false);
    expect(isSampleDataRunning(readySampleData)).toBe(false);
    expect(isSampleDataRunning(failedSampleData)).toBe(false);
    expect(isSampleDataRunning(undefined)).toBe(false);
  });

  it('asks again every second while sample data is being added, and stops once it’s ready', async () => {
    vi.useFakeTimers();
    const requests = answerWith(
      addingSampleData(10, 'people'),
      addingSampleData(60, 'posts'),
      readySampleData
    );
    const observer = new QueryObserver(createQueryClient({maxRetries: 0}), sampleDataQuery);
    const unsubscribe = observer.subscribe(() => {});
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(requests).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(1000);
      expect(requests).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1000);
      expect(requests).toHaveLength(3);
      expect(observer.getCurrentResult().data?.state).toBe('ready');

      await vi.advanceTimersByTimeAsync(10_000);
      expect(requests).toHaveLength(3);
    } finally {
      unsubscribe();
    }
  });
});
