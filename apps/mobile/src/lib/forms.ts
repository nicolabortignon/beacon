// What happens when a form is sent, without React: validate, call the server, and turn failures
// into field errors plus at most one alert. Pure apart from the injected calls, so it can be
// unit-tested in Node.

import type { ProfileUpdate, User } from '@beacon/core';
import type { ApiError, ApiResult } from './api';
import { apiErrorMessage, signInErrorMessage, type ErrorMessage } from './messages';
import type { SignedOutReason } from './sessionState';
import {
  PROFILE_FIELDS,
  SIGN_IN_FIELDS,
  hasErrors,
  matchFieldErrors,
  profileChanges,
  validateProfile,
  validateSignIn,
  type FieldErrors,
  type ProfileDraft,
  type ProfileField,
  type SignInField,
  type SignInValues,
} from './validation';

export interface FormFailure<F extends string> {
  readonly kind: 'failed';
  readonly fieldErrors: FieldErrors<F>;
  /** A message for the whole form, when the problem isn't (only) about one field. */
  readonly alert: ErrorMessage | null;
}

/** Field errors from `validation_failed`; anything else becomes one alert. */
export function formFailure<F extends string>(
  error: ApiError,
  fields: readonly F[],
  message: (error: ApiError) => ErrorMessage = apiErrorMessage,
): FormFailure<F> {
  if (error.kind === 'http' && error.code === 'validation_failed') {
    const { byField, other } = matchFieldErrors(error.fieldErrors, fields);
    if (other.length === 0 && hasErrors(byField)) return { kind: 'failed', fieldErrors: byField, alert: null };
    const generic = message(error);
    return { kind: 'failed', fieldErrors: byField, alert: { title: generic.title, detail: other.length > 0 ? other.join(' ') : generic.detail } };
  }
  return { kind: 'failed', fieldErrors: {}, alert: message(error) };
}

export type SignInOutcome =
  | { readonly kind: 'signed-in' }
  /** Abandoned, because the app connected to another server meanwhile: nothing to report. */
  | { readonly kind: 'cancelled' }
  | FormFailure<SignInField>;

export async function submitSignIn(
  values: SignInValues,
  signIn: (credentials: SignInValues) => Promise<ApiResult<unknown>>,
): Promise<SignInOutcome> {
  const fieldErrors = validateSignIn(values);
  if (hasErrors(fieldErrors)) return { kind: 'failed', fieldErrors, alert: null };
  const result = await signIn({ email: values.email.trim(), password: values.password });
  if (result.ok) return { kind: 'signed-in' };
  if (result.error.kind === 'aborted') return { kind: 'cancelled' };
  return formFailure(result.error, SIGN_IN_FIELDS, signInErrorMessage);
}

export type SaveProfileOutcome =
  | { readonly kind: 'saved'; readonly user: User }
  /** Nothing changed, so nothing was sent. */
  | { readonly kind: 'unchanged' }
  | FormFailure<ProfileField>;

export async function saveProfile(
  user: User,
  draft: ProfileDraft,
  update: (changes: ProfileUpdate) => Promise<ApiResult<User>>,
): Promise<SaveProfileOutcome> {
  const fieldErrors = validateProfile(draft);
  if (hasErrors(fieldErrors)) return { kind: 'failed', fieldErrors, alert: null };
  const changes = profileChanges(user, draft);
  if (Object.keys(changes).length === 0) return { kind: 'unchanged' };
  const result = await update(changes);
  return result.ok ? { kind: 'saved', user: result.data } : formFailure(result.error, PROFILE_FIELDS);
}

/** Shown on sign-in after the server ended the session. */
export const SESSION_ENDED: ErrorMessage = { title: 'Your session has ended', detail: 'Sign in again to continue.' };

/** Shown on sign-in after a password change or reset (on another device) ended the session. */
export const PASSWORD_CHANGED: ErrorMessage = { title: 'Your password was changed', detail: 'Sign in again.' };

const SIGNED_OUT_NOTICES: Readonly<Record<SignedOutReason, ErrorMessage>> = {
  expired: SESSION_ENDED,
  password_changed: PASSWORD_CHANGED,
};

/**
 * The one message on the sign-in screen: the last attempt's alert, which stays until the next
 * outcome replaces it, or else why the session ended, only until the first attempt, so that
 * retries don't read it out again.
 */
export function signInNotice(
  alert: ErrorMessage | null,
  signedOutReason: SignedOutReason | null,
  attempts: number,
): { readonly message: ErrorMessage; readonly tone: 'error' | 'notice' } | null {
  if (alert !== null) return { message: alert, tone: 'error' };
  if (signedOutReason !== null && attempts === 0) return { message: SIGNED_OUT_NOTICES[signedOutReason], tone: 'notice' };
  return null;
}
