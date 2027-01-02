// Changing your password (Settings › Signed-in devices › Change password), without React: check the
// form, send it, turn refusals into field errors, and on success carry on with the session's new
// token. Pure apart from the injected calls, so it can be unit-tested in Node.

import type { PasswordChanged } from './accountsApi';
import { endsSession, type ApiError, type ApiResult } from './api';
import { formFailure, type FormFailure } from './forms';
import { hasErrors, matchFieldErrors, type FieldErrors } from './validation';

/** In the order the form shows them, for focusing the first invalid one. */
export const PASSWORD_FIELDS = ['currentPassword', 'newPassword', 'confirmPassword'] as const;
export type PasswordField = (typeof PASSWORD_FIELDS)[number];
export type PasswordValues = Readonly<Record<PasswordField, string>>;

/** The server's shortest password, in characters. */
export const PASSWORD_MIN_LENGTH = 12;

/** Help text under the new password. The server checks every rule; the form only the length. */
export const PASSWORD_RULES = 'At least 12 characters. Not your name, email address or organisation’s name, and not a common password.';

/** For a `weak_password` refusal that doesn't say why. */
export const WEAK_PASSWORD_MESSAGE = 'This password is too easy to guess. Try a longer phrase that isn’t your email address.';

/**
 * Every field filled and the confirmation matching, plus the server's rules it can check alone (so
 * they don't cost one of the limited attempts). Passwords are taken as typed: spaces count.
 */
export function validatePasswordChange(values: PasswordValues): FieldErrors<PasswordField> {
  const errors: FieldErrors<PasswordField> = {};
  if (values.currentPassword === '') errors.currentPassword = 'Enter your current password.';
  if (values.newPassword === '') errors.newPassword = 'Enter a new password.';
  // Counted in characters, as the server counts them, not UTF-16 units.
  else if (Array.from(values.newPassword).length < PASSWORD_MIN_LENGTH) errors.newPassword = `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
  else if (values.newPassword === values.currentPassword) errors.newPassword = 'Choose a new password, not your current one.';
  if (values.confirmPassword === '') errors.confirmPassword = 'Enter your new password again.';
  else if (values.confirmPassword !== values.newPassword) errors.confirmPassword = 'This doesn’t match your new password.';
  return errors;
}

export type PasswordChangeOutcome =
  | { readonly kind: 'changed'; readonly sessionsEnded: number }
  /**
   * Nothing to report: the request was cancelled, or the session ended (the app is back on
   * sign-in, which says why).
   */
  | { readonly kind: 'cancelled' }
  | FormFailure<PasswordField>;

export interface PasswordChangeDependencies {
  /** `POST /me/password` (`changePassword`). */
  readonly change: (passwords: { readonly currentPassword: string; readonly newPassword: string }) => Promise<ApiResult<PasswordChanged>>;
  /** The session's `replaceToken`: false when the session had already ended. */
  readonly replaceToken: (token: string) => Promise<boolean>;
}

export async function submitPasswordChange(values: PasswordValues, deps: PasswordChangeDependencies): Promise<PasswordChangeOutcome> {
  const fieldErrors = validatePasswordChange(values);
  if (hasErrors(fieldErrors)) return { kind: 'failed', fieldErrors, alert: null };
  const result = await deps.change({ currentPassword: values.currentPassword, newPassword: values.newPassword });
  if (!result.ok) {
    if (result.error.kind === 'aborted' || endsSession(result.error)) return { kind: 'cancelled' };
    return passwordChangeFailure(result.error);
  }
  // First of all: the old token stopped working when the server answered.
  if (!(await deps.replaceToken(result.data.token))) return { kind: 'cancelled' };
  return { kind: 'changed', sessionsEnded: result.data.sessionsEnded };
}

/**
 * `validation_failed` on `currentPassword` and `newPassword` goes on those fields, as does
 * `weak_password` (a correct current password, but a refused new one), with the server's reason.
 * Anything else, such as too many attempts or no answer, is one alert.
 */
export function passwordChangeFailure(error: ApiError): FormFailure<PasswordField> {
  if (error.kind === 'http' && error.code === 'weak_password') {
    const reason = matchFieldErrors(error.fieldErrors, PASSWORD_FIELDS).byField.newPassword ?? error.detail;
    return { kind: 'failed', fieldErrors: { newPassword: reason !== null && reason.trim() !== '' ? reason : WEAK_PASSWORD_MESSAGE }, alert: null };
  }
  return formFailure(error, PASSWORD_FIELDS);
}

/** The toast after a change. */
export function passwordChangedMessage(sessionsEnded: number): string {
  return sessionsEnded > 0 ? 'Password changed. Other devices were signed out.' : 'Password changed.';
}
