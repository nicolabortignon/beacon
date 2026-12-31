import {ApiError} from '@beacon/api';
import {QueryClient} from '@tanstack/react-query';

function isClientError(error: Error): boolean {
  return error instanceof ApiError && error.status >= 400 && error.status < 500;
}

/**
 * The app's QueryClient, used by main.tsx and the tests alike. Failed queries are retried up to
 * `maxRetries` times, except when the server rejected the request with a 4xx status: asking again
 * won't change its answer.
 */
export function createQueryClient({maxRetries = 3}: {maxRetries?: number} = {}): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: (failureCount, error) => !isClientError(error) && failureCount < maxRetries
      }
    }
  });
}
