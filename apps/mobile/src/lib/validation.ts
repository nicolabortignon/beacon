// Form checks and normalisation, without React. Pure, so it can be unit-tested in Node. The server
// validates everything again; these catch common mistakes before a round trip.

import type { ProfileUpdate, User } from '@beacon/core';
import type { FieldError } from './api';

export type FieldErrors<F extends string> = Partial<Record<F, string>>;

export function hasErrors(errors: FieldErrors<string>): boolean {
  return Object.values(errors).some((message) => message !== undefined && message !== '');
}

// Sign in

export type SignInField = 'email' | 'password';
export const SIGN_IN_FIELDS: readonly SignInField[] = ['email', 'password'];

export interface SignInValues {
  readonly email: string;
  readonly password: string;
}

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+$/;

/** Only presence and shape: password rules are for choosing a password, not for signing in. */
export function validateSignIn(values: SignInValues): FieldErrors<SignInField> {
  const errors: FieldErrors<SignInField> = {};
  const email = values.email.trim();
  if (email === '') errors.email = 'Enter your email address.';
  else if (!EMAIL_SHAPE.test(email)) errors.email = 'Enter an email address like name@example.com.';
  if (values.password === '') errors.password = 'Enter your password.';
  return errors;
}

// Profile

export const PROFILE_FIELDS = ['displayName', 'jobTitle', 'department', 'location', 'pronouns', 'timeZone', 'bio'] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];
type OptionalProfileField = Exclude<ProfileField, 'displayName'>;
const OPTIONAL_FIELDS: readonly OptionalProfileField[] = ['jobTitle', 'department', 'location', 'pronouns', 'timeZone', 'bio'];

/** The edit form's values: every field as text, empty when not set. */
export type ProfileDraft = Readonly<Record<ProfileField, string>>;

/**
 * Longest values in characters. Deliberately generous: the server has the final say, and its
 * field errors are shown the same way.
 */
export const PROFILE_LIMITS: Readonly<Record<ProfileField, number>> = {
  displayName: 100,
  jobTitle: 100,
  department: 100,
  location: 100,
  pronouns: 50,
  timeZone: 64,
  bio: 2000,
};

/** An IANA name such as Europe/London, America/Argentina/Buenos_Aires or UTC. The server checks it exists. */
const TIME_ZONE_SHAPE = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;

export function profileDraft(user: User): ProfileDraft {
  return {
    displayName: user.displayName,
    jobTitle: user.jobTitle ?? '',
    department: user.department ?? '',
    location: user.location ?? '',
    pronouns: user.pronouns ?? '',
    timeZone: user.timeZone ?? '',
    bio: user.bio ?? '',
  };
}

export function validateProfile(draft: ProfileDraft): FieldErrors<ProfileField> {
  const errors: FieldErrors<ProfileField> = {};
  if (draft.displayName.trim() === '') errors.displayName = 'Enter your name.';
  for (const field of PROFILE_FIELDS) {
    // Counted in characters, not UTF-16 units, so emoji and accented names aren't penalised.
    if (errors[field] === undefined && Array.from(draft[field].trim()).length > PROFILE_LIMITS[field]) {
      errors[field] = `Use ${PROFILE_LIMITS[field].toLocaleString('en-GB')} characters or fewer.`;
    }
  }
  const zone = draft.timeZone.trim();
  if (errors.timeZone === undefined && zone !== '' && !TIME_ZONE_SHAPE.test(zone)) {
    errors.timeZone = 'Use a time zone name like Europe/London.';
  }
  return errors;
}

/** The fields that changed, trimmed. An emptied optional field is sent as null, which clears it. */
export function profileChanges(user: User, draft: ProfileDraft): ProfileUpdate {
  const changes: { -readonly [K in keyof ProfileUpdate]: ProfileUpdate[K] } = {};
  const displayName = draft.displayName.trim();
  if (displayName !== user.displayName) changes.displayName = displayName;
  for (const field of OPTIONAL_FIELDS) {
    const value = draft[field].trim();
    const next = value === '' ? null : value;
    if (next !== user[field]) changes[field] = next;
  }
  return changes;
}

/** The first field with an error, in the order the form shows them; null when none has one. */
export function firstInvalidField<F extends string>(errors: FieldErrors<F>, order: readonly F[]): F | null {
  return order.find((field) => errors[field] !== undefined && errors[field] !== '') ?? null;
}

/**
 * Splits the server's field errors into those for this form's fields (camelCase or snake_case)
 * and the rest, which the form shows in one message.
 */
export function matchFieldErrors<F extends string>(
  errors: readonly FieldError[],
  fields: readonly F[],
): { readonly byField: FieldErrors<F>; readonly other: readonly string[] } {
  const byField: FieldErrors<F> = {};
  const other: string[] = [];
  for (const { field, message } of errors) {
    const key = field.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());
    const known = fields.find((name) => name === key);
    if (known !== undefined && byField[known] === undefined) byField[known] = message;
    else other.push(message);
  }
  return { byField, other };
}
