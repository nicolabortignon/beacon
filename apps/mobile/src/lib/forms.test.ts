import type { ProfileUpdate, User } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import type { ApiError, ApiResult } from './api';
import { PASSWORD_CHANGED, SESSION_ENDED, saveProfile, signInNotice, submitSignIn } from './forms';
import { profileDraft } from './validation';

const user: User = {
  id: 'u1',
  email: 'ada@example.com',
  displayName: 'Ada Lovelace',
  jobTitle: null,
  department: null,
  location: null,
  pronouns: null,
  bio: null,
  timeZone: null,
  orgRole: 'member',
  status: 'active',
  createdAt: '2026-12-30T10:00:00Z',
  photo: null,
};

const httpError = (status: number, extra: Partial<Extract<ApiError, { kind: 'http' }>> = {}): ApiError => ({
  kind: 'http',
  status,
  code: null,
  title: null,
  detail: null,
  fieldErrors: [],
  retryAfterSeconds: null,
  ...extra,
});

const failing = (error: ApiError) => async (): Promise<ApiResult<never>> => ({ ok: false, error });

describe('submitSignIn', () => {
  it('signs in with the trimmed email', async () => {
    const signIn = vi.fn(async (): Promise<ApiResult<unknown>> => ({ ok: true, data: user }));
    expect(await submitSignIn({ email: ' ada@example.com ', password: 'pw' }, signIn)).toEqual({ kind: 'signed-in' });
    expect(signIn).toHaveBeenCalledWith({ email: 'ada@example.com', password: 'pw' });
  });

  it('shows field errors without contacting the server', async () => {
    const signIn = vi.fn();
    const outcome = await submitSignIn({ email: '', password: '' }, signIn);
    expect(outcome).toMatchObject({ kind: 'failed', alert: null, fieldErrors: { email: 'Enter your email address.' } });
    expect(signIn).not.toHaveBeenCalled();
  });

  it('explains wrong details in one alert', async () => {
    const outcome = await submitSignIn({ email: 'ada@example.com', password: 'nope' }, failing(httpError(401, { code: 'invalid_credentials' })));
    expect(outcome).toEqual({
      kind: 'failed',
      fieldErrors: {},
      alert: { title: 'Email or password is incorrect', detail: 'Check them and try again. Passwords are case-sensitive.' },
    });
  });

  it('says when to try again after too many attempts', async () => {
    const outcome = await submitSignIn(
      { email: 'ada@example.com', password: 'nope' },
      failing(httpError(429, { code: 'rate_limited', retryAfterSeconds: 45 })),
    );
    expect(outcome).toMatchObject({ alert: { title: 'Too many sign-in attempts', detail: 'Try again in 45 seconds.' } });
  });

  it('puts server field errors on the fields', async () => {
    const outcome = await submitSignIn(
      { email: 'ada@example.com', password: 'pw' },
      failing(httpError(422, { code: 'validation_failed', fieldErrors: [{ field: 'email', message: 'Enter a valid email address.' }] })),
    );
    expect(outcome).toEqual({ kind: 'failed', fieldErrors: { email: 'Enter a valid email address.' }, alert: null });
  });

  it('treats a sign-in cancelled by a server change as cancelled, with no message', async () => {
    expect(await submitSignIn({ email: 'ada@example.com', password: 'pw' }, failing({ kind: 'aborted' }))).toEqual({ kind: 'cancelled' });
  });

  it('explains an unreachable server', async () => {
    const outcome = await submitSignIn({ email: 'ada@example.com', password: 'pw' }, failing({ kind: 'network' }));
    expect(outcome).toMatchObject({ alert: { title: "Can't reach the server" } });
  });
});

describe('saveProfile', () => {
  it('sends only the changes and returns the saved user', async () => {
    const saved = { ...user, jobTitle: 'Engineer' };
    const update = vi.fn(async (_changes: ProfileUpdate): Promise<ApiResult<User>> => ({ ok: true, data: saved }));
    const outcome = await saveProfile(user, { ...profileDraft(user), jobTitle: ' Engineer ' }, update);
    expect(update).toHaveBeenCalledWith({ jobTitle: 'Engineer' });
    expect(outcome).toEqual({ kind: 'saved', user: saved });
  });

  it('sends nothing when nothing changed', async () => {
    const update = vi.fn();
    expect(await saveProfile(user, profileDraft(user), update)).toEqual({ kind: 'unchanged' });
    expect(update).not.toHaveBeenCalled();
  });

  it('stops at local validation errors', async () => {
    const update = vi.fn();
    expect(await saveProfile(user, { ...profileDraft(user), displayName: '' }, update)).toEqual({
      kind: 'failed',
      fieldErrors: { displayName: 'Enter your name.' },
      alert: null,
    });
    expect(update).not.toHaveBeenCalled();
  });

  it('shows server field errors on fields, and others in one alert', async () => {
    const outcome = await saveProfile(
      user,
      { ...profileDraft(user), timeZone: 'Europe/Londn' },
      failing(
        httpError(422, {
          code: 'validation_failed',
          fieldErrors: [
            { field: 'timeZone', message: 'Unknown time zone.' },
            { field: 'profile', message: 'Profiles are read-only during migration.' },
          ],
        }),
      ),
    );
    expect(outcome).toEqual({
      kind: 'failed',
      fieldErrors: { timeZone: 'Unknown time zone.' },
      alert: { title: 'Some details need changing', detail: 'Profiles are read-only during migration.' },
    });
  });

  it('explains other failures in an alert', async () => {
    const outcome = await saveProfile(user, { ...profileDraft(user), pronouns: 'she/her' }, failing(httpError(503)));
    expect(outcome).toMatchObject({ kind: 'failed', fieldErrors: {}, alert: { title: "The server isn't available right now" } });
  });
});

describe('signInNotice', () => {
  const wrongDetails = { title: 'Email or password is incorrect', detail: 'Check them and try again.' };

  it('shows the session-ended notice until the person tries to sign in', () => {
    expect(signInNotice(null, 'expired', 0)).toEqual({ message: SESSION_ENDED, tone: 'notice' });
    expect(signInNotice(null, null, 0)).toBeNull();
  });

  it('shows the last attempt\'s error instead', () => {
    expect(signInNotice(wrongDetails, 'expired', 1)).toEqual({ message: wrongDetails, tone: 'error' });
  });

  it('does not bring the session-ended notice back after an attempt', () => {
    // An attempt that only had field errors leaves no alert.
    expect(signInNotice(null, 'expired', 1)).toBeNull();
  });

  it('says so when a password change ended the session, until the person tries to sign in', () => {
    expect(PASSWORD_CHANGED).toEqual({ title: 'Your password was changed', detail: 'Sign in again.' });
    expect(signInNotice(null, 'password_changed', 0)).toEqual({ message: PASSWORD_CHANGED, tone: 'notice' });
    expect(signInNotice(null, 'password_changed', 1)).toBeNull();
    expect(signInNotice(wrongDetails, 'password_changed', 1)).toEqual({ message: wrongDetails, tone: 'error' });
  });
});
