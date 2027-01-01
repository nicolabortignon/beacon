import {MutationObserver, type QueryClient} from '@tanstack/react-query';

/**
 * Sends `request` as a mutation of `queryClient`, so what the app does with failed mutations
 * happens to it too: a 401 signs the reader out (see watchForSignOut in lib/session.ts). For the
 * requests made outside useMutation: posts and comments being sent, reactions and view reports.
 * They go out whether or not the browser thinks it's online, and fail as they did, so their
 * callers can put things back. Nothing of them stays in the query client once they've settled:
 * what was sent can be what the reader wrote.
 */
export async function sendAsMutation<T>(queryClient: QueryClient, request: () => Promise<T>): Promise<T> {
  const observer = new MutationObserver<T, Error, void>(queryClient, {
    mutationFn: request,
    networkMode: 'always',
    gcTime: 0
  });
  try {
    return await observer.mutate();
  } finally {
    observer.reset();
  }
}
