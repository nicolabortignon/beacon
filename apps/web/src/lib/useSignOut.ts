import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useRouter} from '@tanstack/react-router';
import {accountsApi} from './accounts';
import {errorMessage} from './errors';
import {isUnauthorized} from './http';
import {clearAccountData} from './session';
import {toast} from './toast';

/**
 * Signs out of this device: ends the session on the server, forgets everything loaded for the
 * person and goes to the sign-in page. (A 401 means the session had already ended; the session
 * watcher takes over then.)
 */
export function useSignOut() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useMutation({
    mutationFn: accountsApi.logout,
    onSuccess: async () => {
      clearAccountData(queryClient);
      await router.navigate({to: '/sign-in', replace: true});
      toast('neutral', 'You’ve signed out.');
    },
    onError: error => {
      if (!isUnauthorized(error)) {
        toast('negative', `You couldn’t be signed out. ${errorMessage(error)}`);
      }
    }
  });
}
