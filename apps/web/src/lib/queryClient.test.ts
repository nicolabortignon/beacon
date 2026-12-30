import {ApiError} from '@beacon/api';
import {describe, expect, it, vi} from 'vitest';
import {createQueryClient} from './queryClient';

describe('createQueryClient', () => {
  it('does not retry a request the server rejected with a 4xx status', async () => {
    const queryFn = vi.fn(async () => {
      throw new ApiError(404);
    });

    await expect(
      createQueryClient().fetchQuery({queryKey: ['missing'], queryFn, retryDelay: 0})
    ).rejects.toBeInstanceOf(ApiError);
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it('retries failures that may pass, such as network errors and 5xx, up to three times', async () => {
    const offline = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const unavailable = vi.fn(async () => {
      throw new ApiError(503);
    });

    await expect(
      createQueryClient().fetchQuery({queryKey: ['offline'], queryFn: offline, retryDelay: 0})
    ).rejects.toThrow('Failed to fetch');
    await expect(
      createQueryClient().fetchQuery({queryKey: ['down'], queryFn: unavailable, retryDelay: 0})
    ).rejects.toBeInstanceOf(ApiError);
    expect(offline).toHaveBeenCalledTimes(4);
    expect(unavailable).toHaveBeenCalledTimes(4);
  });
});
