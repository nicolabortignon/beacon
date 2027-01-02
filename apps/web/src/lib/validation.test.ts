import {describe, expect, it} from 'vitest';

import {ApiProblemError} from './http';
import {WEAK_PASSWORD_MESSAGE, weakPasswordMessage} from './validation';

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
