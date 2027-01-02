// Toasts for what the person does (the kit's ToastProvider shows them): a failure's words on one
// line, and "Try again" only when asking again could work, as on the web (apps/web/src/lib/toast.ts).

import { useShowToast, type ToastOptions } from '@beacon/ui-native';
import { useCallback } from 'react';
import type { ApiError } from './api';
import { failureDialog } from './messages';

export const TRY_AGAIN = 'Try again';

/** The server refused the request (4xx): asking again would get the same answer. */
export function isClientError(error: ApiError): boolean {
  return error.kind === 'http' && error.status >= 400 && error.status < 500;
}

/**
 * "Try again" for a failed action's toast, when asking again could succeed: Beacon couldn't be
 * reached or took too long, or ran into a problem of its own (5xx). Its refusals (4xx) get no button:
 * asking again won't change the answer, and the message says what to do instead. `retry` repeats the
 * same request with the same inputs.
 */
export function tryAgain(error: ApiError, retry: () => void): ToastOptions | undefined {
  return isClientError(error) ? undefined : { actionLabel: TRY_AGAIN, onAction: retry };
}

/**
 * A failure dialog's words on one line, for a toast: "The post wasn’t pinned. Can't reach the
 * server. Check your connection, then try again." Null when there's nothing to say (the session
 * ended: sign-in is already showing).
 */
export function failureText(dialog: { readonly title: string; readonly message: string } | null): string | null {
  if (dialog === null) return null;
  const stop = /[.!?…]$/.test(dialog.title) ? '' : '.';
  return `${dialog.title}${stop} ${dialog.message}`;
}

/** Shows what didn't happen and why; with `retry`, "Try again" where asking again could work. */
export type ShowFailure = (what: string, error: ApiError, retry?: () => void) => void;

/**
 * A failed action as a negative toast, which stays until it's dismissed: `showFailure('The post
 * wasn’t pinned', error, () => setPinned(true))`. Nothing shows once the session has ended.
 */
export function useShowFailure(): ShowFailure {
  const showToast = useShowToast();
  return useCallback(
    (what, error, retry) => {
      const message = failureText(failureDialog(what, error));
      if (message !== null) showToast('negative', message, retry === undefined ? undefined : tryAgain(error, retry));
    },
    [showToast],
  );
}

/**
 * Whether the system confirms a copy itself, so the app shouldn't as well: Android 13 (API 33) and
 * later show what was copied at the bottom of the screen.
 */
export function systemConfirmsCopy(os: string, version: string | number): boolean {
  return os === 'android' && Number(version) >= 33;
}
