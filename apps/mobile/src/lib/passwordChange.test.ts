import { describe, expect, it, vi } from 'vitest';
import type { PasswordChanged } from './accountsApi';
import type { ApiError, ApiResult } from './api';
import {
  PASSWORD_FIELDS,
  WEAK_PASSWORD_MESSAGE,
  passwordChangedMessage,
  submitPasswordChange,
  validatePasswordChange,
  type PasswordValues,
} from './passwordChange';
import { firstInvalidField } from './validation';

const valid: PasswordValues = {
  currentPassword: 'old secret phrase',
  newPassword: 'correct horse battery staple',
  confirmPassword: 'correct horse battery staple',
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

function deps(result: ApiResult<PasswordChanged> = { ok: true, data: { sessionsEnded: 2, token: 'rotated' } }, replaced = true) {
  const steps: string[] = [];
  return {
    steps,
    change: vi.fn(async () => {
      steps.push('change');
      return result;
    }),
    replaceToken: vi.fn(async (token: string) => {
      steps.push(`replace ${token}`);
      return replaced;
    }),
  };
}

describe('validatePasswordChange', () => {
  it('asks for every field', () => {
    expect(validatePasswordChange({ currentPassword: '', newPassword: '', confirmPassword: '' })).toEqual({
      currentPassword: 'Enter your current password.',
      newPassword: 'Enter a new password.',
      confirmPassword: 'Enter your new password again.',
    });
  });

  it('checks the confirmation matches', () => {
    expect(validatePasswordChange({ ...valid, confirmPassword: 'correct horse battery stapel' })).toEqual({
      confirmPassword: 'This doesn’t match your new password.',
    });
  });

  it('catches the rules it can check without the server, counting characters rather than UTF-16 units', () => {
    expect(validatePasswordChange({ ...valid, newPassword: 'short', confirmPassword: 'short' })).toEqual({
      newPassword: 'Use at least 12 characters.',
    });
    const emoji = '🔑'.repeat(11);
    expect(validatePasswordChange({ ...valid, newPassword: emoji, confirmPassword: emoji })).toEqual({ newPassword: 'Use at least 12 characters.' });
    expect(validatePasswordChange({ ...valid, newPassword: valid.currentPassword, confirmPassword: valid.currentPassword })).toEqual({
      newPassword: 'Choose a new password, not your current one.',
    });
  });

  it('takes passwords as typed, spaces included', () => {
    expect(validatePasswordChange({ currentPassword: '   ', newPassword: ' spaced out phrase ', confirmPassword: ' spaced out phrase ' })).toEqual({});
  });
});

describe('submitPasswordChange', () => {
  it('sends nothing while the form has mistakes', async () => {
    const d = deps();
    const outcome = await submitPasswordChange({ ...valid, confirmPassword: 'something else' }, d);
    expect(outcome).toEqual({ kind: 'failed', fieldErrors: { confirmPassword: 'This doesn’t match your new password.' }, alert: null });
    expect(d.change).not.toHaveBeenCalled();
  });

  it('sends the current and new passwords, then puts the new token in place before reporting success', async () => {
    const d = deps();
    expect(await submitPasswordChange(valid, d)).toEqual({ kind: 'changed', sessionsEnded: 2 });
    expect(d.change).toHaveBeenCalledWith({ currentPassword: 'old secret phrase', newPassword: 'correct horse battery staple' });
    expect(d.steps).toEqual(['change', 'replace rotated']);
  });

  it('reports nothing when the session ended while the change was on its way', async () => {
    expect(await submitPasswordChange(valid, deps(undefined, false))).toEqual({ kind: 'cancelled' });
  });

  it('puts the server’s field errors on their fields, the first one to be focused', async () => {
    const d = deps({
      ok: false,
      error: httpError(422, {
        code: 'validation_failed',
        fieldErrors: [
          { field: 'newPassword', message: 'This password is too common. Choose one that’s harder to guess.' },
          { field: 'currentPassword', message: 'Your current password is incorrect.' },
        ],
      }),
    });
    const outcome = await submitPasswordChange(valid, d);
    expect(outcome).toEqual({
      kind: 'failed',
      fieldErrors: {
        currentPassword: 'Your current password is incorrect.',
        newPassword: 'This password is too common. Choose one that’s harder to guess.',
      },
      alert: null,
    });
    expect(outcome.kind === 'failed' && firstInvalidField(outcome.fieldErrors, PASSWORD_FIELDS)).toBe('currentPassword');
    expect(d.replaceToken).not.toHaveBeenCalled();
  });

  it('puts a refused new password on its field, with the server’s reason', async () => {
    const personal = 'Choose a password that isn’t based on your name, your email address or your organisation’s name.';
    const withField = httpError(422, { code: 'weak_password', detail: personal, fieldErrors: [{ field: 'newPassword', message: personal }] });
    expect(await submitPasswordChange(valid, deps({ ok: false, error: withField }))).toEqual({
      kind: 'failed',
      fieldErrors: { newPassword: personal },
      alert: null,
    });
    const detailOnly = httpError(422, { code: 'weak_password', detail: personal });
    expect(await submitPasswordChange(valid, deps({ ok: false, error: detailOnly }))).toMatchObject({ fieldErrors: { newPassword: personal } });
    const noReason = httpError(422, { code: 'weak_password' });
    expect(await submitPasswordChange(valid, deps({ ok: false, error: noReason }))).toMatchObject({ fieldErrors: { newPassword: WEAK_PASSWORD_MESSAGE } });
  });

  it('says how long to wait after too many attempts', async () => {
    const limited = httpError(429, { code: 'rate_limited', retryAfterSeconds: 600 });
    expect(await submitPasswordChange(valid, deps({ ok: false, error: limited }))).toEqual({
      kind: 'failed',
      fieldErrors: {},
      alert: { title: 'Too many attempts', detail: 'Try again in 10 minutes.' },
    });
  });

  it('explains a request that got no answer', async () => {
    expect(await submitPasswordChange(valid, deps({ ok: false, error: { kind: 'network' } }))).toEqual({
      kind: 'failed',
      fieldErrors: {},
      alert: { title: "Can't reach the server", detail: 'Check your connection, then try again.' },
    });
  });

  it('reports nothing when the session has ended (sign-in says why) or the request was cancelled', async () => {
    const ended = httpError(401, { code: 'password_changed' });
    expect(await submitPasswordChange(valid, deps({ ok: false, error: ended }))).toEqual({ kind: 'cancelled' });
    expect(await submitPasswordChange(valid, deps({ ok: false, error: { kind: 'aborted' } }))).toEqual({ kind: 'cancelled' });
  });
});

describe('passwordChangedMessage', () => {
  it('says whether other devices were signed out', () => {
    expect(passwordChangedMessage(2)).toBe('Password changed. Other devices were signed out.');
    expect(passwordChangedMessage(1)).toBe('Password changed. Other devices were signed out.');
    expect(passwordChangedMessage(0)).toBe('Password changed.');
  });
});
