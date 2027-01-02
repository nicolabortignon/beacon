import {describe, expect, it} from 'vitest';

import {ApiProblemError} from './http';
import {confirmPasswordError, WEAK_PASSWORD_MESSAGE, weakPasswordMessage} from './validation';

const problem = (extra: object) =>
  new ApiProblemError(422, {
    type: 'about:blank',
    title: 'Unprocessable Content',
    status: 422,
    code: 'weak_password',
    ...extra
  });

describe('weakPasswordMessage', () => {
  it('gives the reason the server found', () => {
    const reason = "Choose a password that isn't based on your name.";

    expect(weakPasswordMessage(problem({errors: [{field: 'password', message: reason}]}))).toBe(
      reason
    );
    expect(weakPasswordMessage(problem({detail: reason}))).toBe(reason);
  });

  it('says something general when the server gave no reason', () => {
    expect(weakPasswordMessage(problem({}))).toBe(WEAK_PASSWORD_MESSAGE);
    expect(weakPasswordMessage(problem({detail: '  '}))).toBe(WEAK_PASSWORD_MESSAGE);
  });
});

describe('confirmPasswordError', () => {
  it('asks for the new password again, exactly as typed', () => {
    expect(confirmPasswordError('', 'quiet harbour lantern')).toBe('Enter the new password again.');
    expect(confirmPasswordError('quiet harbour lanterns', 'quiet harbour lantern')).toBe(
      'The passwords don’t match.'
    );
    expect(confirmPasswordError('quiet harbour lantern', 'quiet harbour lantern')).toBeNull();
  });
});
