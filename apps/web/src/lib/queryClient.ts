import {ApiError} from '@beacon/api';
import {QueryClient} from '@tanstack/react-query';
import {chatKeys} from './chat';
import {unsentPostsKey} from './unsent';

function isClientError(error: Error): boolean {
  return error instanceof ApiError && error.status >= 400 && error.status < 500;
}

/**
 * The app's QueryClient, used by main.tsx and the tests alike. Failed queries are retried up to
 * `maxRetries` times, except when the server rejected the request with a 4xx status: asking again
 * won't change its answer.
 */
export function createQueryClient({maxRetries = 3}: {maxRetries?: number} = {}): QueryClient {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: (failureCount, error) => !isClientError(error) && failureCount < maxRetries
      }
    }
  });
  // Posts that weren't published stay until they're sent or discarded, or the reader signs out.
  queryClient.setQueryDefaults(unsentPostsKey, {gcTime: Infinity, staleTime: Infinity});
  // So do chat messages on their way or not sent, until they're sent or the reader signs out.
  queryClient.setQueryDefaults(chatKeys.outboxes, {gcTime: Infinity, staleTime: Infinity});
  return queryClient;
}
