import {ApiError} from '@beacon/api';
import {describe, expect, it} from 'vitest';
import {ApiProblemError, isUnauthorized, parseRetryAfter, problemOf} from './http';

describe('ApiProblemError', () => {
  const invalid = new ApiProblemError(422, {
    type: 'about:blank',
    title: 'Error',
    status: 422,
    code: 'validation_failed',
    errors: [
      {field: 'displayName', message: 'Enter your name.'},
      {field: 'displayName', message: 'A second message for the same field.'},
      {field: 'client', message: 'Unknown client.'}
    ]
  });

  it('is an ApiError carrying the problem details and code the server sent', () => {
    expect(invalid).toBeInstanceOf(ApiError);
    expect(invalid.status).toBe(422);
    expect(invalid.code).toBe('validation_failed');
    expect(problemOf(invalid)).toBe(invalid);
    expect(problemOf(new Error('other'))).toBeUndefined();
  });

  it('keeps the first message for each field', () => {
    expect(invalid.fieldErrors).toEqual({
      displayName: 'Enter your name.',
      client: 'Unknown client.'
    });
  });

  it('picks out the field errors for the fields a form has', () => {
    expect(invalid.fieldErrorsIn(['displayName', 'password'])).toEqual({
      displayName: 'Enter your name.'
    });
    expect(invalid.fieldErrorsIn(['password'])).toEqual({});
  });

  it('has no code or field errors when the error body wasn’t a problem', () => {
    const gateway = new ApiProblemError(502);
    expect(gateway.problem).toBeUndefined();
    expect(gateway.code).toBeUndefined();
    expect(gateway.fieldErrors).toEqual({});
  });
});

describe('isUnauthorized', () => {
  it('is true only for HTTP 401 from the API', () => {
    expect(isUnauthorized(new ApiProblemError(401))).toBe(true);
    expect(isUnauthorized(new ApiProblemError(403))).toBe(false);
    expect(isUnauthorized(new TypeError('Failed to fetch'))).toBe(false);
  });
});

describe('parseRetryAfter', () => {
  it('reads seconds and HTTP dates', () => {
    const now = Date.parse('2026-12-30T12:00:00Z');
    expect(parseRetryAfter('30', now)).toBe(30);
    expect(parseRetryAfter('Wed, 30 Dec 2026 12:01:30 GMT', now)).toBe(90);
    expect(parseRetryAfter('Wed, 30 Dec 2026 11:00:00 GMT', now)).toBe(0);
    expect(parseRetryAfter(null, now)).toBeUndefined();
    expect(parseRetryAfter('soon', now)).toBeUndefined();
  });
});
