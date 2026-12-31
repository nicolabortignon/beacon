// Client-side checks that mirror the server's rules, so most mistakes are caught before sending.
// The server stays the authority: it also rejects common passwords.

export const PASSWORD_MIN_LENGTH = 12;

/** Shown under every new-password field before anything is typed. */
export const PASSWORD_RULES =
  'Use at least 12 characters. Avoid common passwords and your email address.';

/** Shown when the server answers `weak_password`. */
export const WEAK_PASSWORD_MESSAGE =
  'This password is too easy to guess. Try a longer phrase that isn’t your email address.';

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

/** A validator for a field that can't be left empty. */
export function required(message: string): (value: string) => string | null {
  return value => (value.trim() === '' ? message : null);
}
