import {MutationObserver, type QueryClient} from '@tanstack/react-query';

/**
 * Sends `request` as a mutation of `queryClient`, so what the app does with failed mutations
 * happens to it too: a 401 signs the reader out (see watchForSignOut in lib/session.ts). For the
 * requests made outside useMutation: comments being sent, reactions and view reports. They go out
 * whether or not the browser thinks it's online, and fail as they did, so their callers can put
 * things back.
 */
export function sendAsMutation<T>(queryClient: QueryClient, request: () => Promise<T>): Promise<T> {
  return new MutationObserver<T, Error, void>(queryClient, {
    mutationFn: request,
    networkMode: 'always'
  }).mutate();
}
