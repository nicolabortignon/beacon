import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useRouter} from '@tanstack/react-router';
import {accountsApi} from './accounts';
import {errorMessage} from './errors';
import {isUnauthorized} from './http';
import {clearAccountData, SIGNS_OUT} from './session';
import {toast} from './toast';
import {dropKeptUnsentPosts} from './unsent';

/**
 * Signs out of this device: ends the session on the server, forgets everything loaded for the
 * person, posts not yet published included, and goes to the sign-in page. (A 401 means the session
 * had already ended; the session watcher takes over then, keeping nothing.)
 */
export function useSignOut() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useMutation({
    mutationFn: accountsApi.logout,
    meta: SIGNS_OUT,
    onSuccess: async () => {
      clearAccountData(queryClient);
      dropKeptUnsentPosts();
      // Nothing on the page can stop this: the session has gone (see LeaveGuard).
      await router.navigate({to: '/sign-in', replace: true, ignoreBlocker: true});
      toast('neutral', 'You’ve signed out.');
    },
    onError: error => {
      if (!isUnauthorized(error)) {
        toast('negative', `You couldn’t be signed out. ${errorMessage(error)}`);
      }
    }
  });
}
