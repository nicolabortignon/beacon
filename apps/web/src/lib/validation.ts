// Client-side checks that mirror the server's rules, so most mistakes are caught before sending.
// The server stays the authority: it also rejects common passwords.

import type {ApiProblemError} from './http';

export const PASSWORD_MIN_LENGTH = 12;

/** Shown under every new-password field before anything is typed. */
export const PASSWORD_RULES =
  'Use at least 12 characters. Avoid common passwords, your name, your email address and your ' +
  'organisation’s name.';

/** Shown when the server answers `weak_password` without saying why. */
export const WEAK_PASSWORD_MESSAGE =
  'This password is too easy to guess. Try a longer phrase that isn’t your email address.';

/**
 * What to say under the password field when the server answers `weak_password`: the server's
 * reason (its field error, or the problem's detail), which names the rule the password broke,
 * such as a name or the organisation's; the general message if it gave none.
 */
export function weakPasswordMessage(problem: ApiProblemError): string {
  const reason = problem.problem?.errors?.[0]?.message ?? problem.problem?.detail;
  return reason?.trim() ? reason : WEAK_PASSWORD_MESSAGE;
}

export function emailError(value: string): string | null {
  const email = value.trim();
  if (email === '') return 'Enter an email address.';
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) return 'Enter an email address like name@example.com.';
  return null;
}

export function newPasswordError(password: string, email?: string): string | null {
  if (password === '') return 'Enter a password.';
  if ([...password].length < PASSWORD_MIN_LENGTH) {
    return `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
  }
  if (email && password.trim().toLowerCase() === email.trim().toLowerCase()) {
    return 'Don’t use your email address as your password.';
  }
  return null;
}

/** For "Confirm new password": the new password typed again, exactly. */
export function confirmPasswordError(confirmation: string, password: string): string | null {
  if (confirmation === '') return 'Enter the new password again.';
  if (confirmation !== password) return 'The passwords don’t match.';
  return null;
}

/** A validator for a field that can't be left empty. */
export function required(message: string): (value: string) => string | null {
  return value => (value.trim() === '' ? message : null);
}
