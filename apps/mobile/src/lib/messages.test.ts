import { describe, expect, it } from 'vitest';
import type { ApiError } from './api';
import { apiErrorMessage, failureDialog, retryAfterText, signInErrorMessage } from './messages';

const http = (status: number, code: Extract<ApiError, { kind: 'http' }>['code'] = null, retryAfterSeconds: number | null = null): ApiError => ({
  kind: 'http',
  status,
  code,
  title: null,
  detail: null,
  fieldErrors: [],
  retryAfterSeconds,
});

describe('retryAfterText', () => {
  it('uses seconds under a minute and whole minutes above', () => {
    expect(retryAfterText(1)).toBe('Try again in 1 second.');
    expect(retryAfterText(42)).toBe('Try again in 42 seconds.');
    expect(retryAfterText(60)).toBe('Try again in 1 minute.');
    expect(retryAfterText(61)).toBe('Try again in 2 minutes.');
  });

  it('falls back when the server gave no time', () => {
    expect(retryAfterText(null)).toBe('Wait a moment, then try again.');
    expect(retryAfterText(0)).toBe('Wait a moment, then try again.');
  });
});

describe('apiErrorMessage', () => {
  it('explains failures without an answer', () => {
    expect(apiErrorMessage({ kind: 'network' }).title).toBe("Can't reach the server");
    expect(apiErrorMessage({ kind: 'timeout' }).title).toBe('The server is taking too long to answer');
  });

  it('uses the problem code when there is one', () => {
    expect(apiErrorMessage(http(403, 'forbidden')).title).toBe("You don't have permission to do that");
    expect(apiErrorMessage(http(429, 'rate_limited', 120)).detail).toBe('Try again in 2 minutes.');
  });

  it('gives the server’s reason for a refusal, when it sends one', () => {
    // An organisation owner or admin reading a group they're not in is told what joining would let them do (Peacock).
    const refusedWith = (detail: string | null): ApiError => ({ kind: 'http', status: 403, code: 'forbidden', title: null, detail, fieldErrors: [], retryAfterSeconds: null });
    const refused = refusedWith('Join the group to post in it.');
    expect(apiErrorMessage(refused)).toEqual({ title: "You don't have permission to do that", detail: 'Join the group to post in it.' });
    expect(failureDialog('You didn’t post', refused)).toEqual({
      title: 'You didn’t post',
      message: "You don't have permission to do that. Join the group to post in it.",
    });
    expect(apiErrorMessage(refusedWith('  ')).detail).toBe('Ask an administrator if you need access.');
    expect(apiErrorMessage(http(403, 'forbidden')).detail).toBe('Ask an administrator if you need access.');
  });

  it('explains the group and post conflicts', () => {
    expect(apiErrorMessage(http(409, 'group_archived')).title).toBe('This group is archived');
    expect(apiErrorMessage(http(409, 'last_admin')).detail).toBe('Make someone else an admin first.');
    expect(apiErrorMessage(http(409, 'company_group')).title).toBe('This can’t be changed in the company-wide group');
    expect(apiErrorMessage(http(409, 'privacy_widening')).title).toBe('This group can’t be made less private');
    expect(apiErrorMessage(http(409, 'pin_limit')).title).toBe('This group already has 3 pinned posts');
  });

  it('says when a password change ended the session', () => {
    expect(apiErrorMessage(http(401, 'password_changed'))).toEqual({ title: 'Your password was changed', detail: 'Sign in again.' });
  });

  it('explains a required group', () => {
    expect(apiErrorMessage(http(409, 'required_group'))).toEqual({
      title: 'Your organisation requires this group',
      detail: 'Nobody it’s required for can leave or be removed, and it can’t be archived, until an owner or admin stops requiring it.',
    });
  });

  it('explains the saved posts limit', () => {
    expect(apiErrorMessage(http(409, 'saved_limit'))).toEqual({
      title: 'You’ve saved 5,000 posts',
      detail: 'That’s the most Beacon keeps. Remove some from Saved first.',
    });
  });

  it('falls back to the status', () => {
    expect(apiErrorMessage(http(502)).title).toBe("The server isn't available right now");
    expect(apiErrorMessage(http(418)).detail).toBe('The server answered with an error (HTTP 418). Try again.');
  });
});

describe('signInErrorMessage', () => {
  it('gives one message for wrong details', () => {
    expect(signInErrorMessage(http(401, 'invalid_credentials')).title).toBe('Email or password is incorrect');
  });

  it('treats a 429 without a code as rate limiting', () => {
    expect(signInErrorMessage(http(429, null, 30))).toEqual({ title: 'Too many sign-in attempts', detail: 'Try again in 30 seconds.' });
  });

  it('explains an instance that has not been set up', () => {
    expect(signInErrorMessage(http(409, 'setup_required')).title).toBe("This server isn't set up yet");
  });
});

describe('failureDialog', () => {
  it('has nothing to say when the session ended, because sign-in is already showing', () => {
    expect(failureDialog("Couldn't sign out of iPhone", http(401, 'unauthorized'))).toBeNull();
  });

  it('names the action that failed and explains why', () => {
    expect(failureDialog("Couldn't sign out of iPhone", { kind: 'network' })).toEqual({
      title: "Couldn't sign out of iPhone",
      message: "Can't reach the server. Check your connection, then try again.",
    });
  });
});
