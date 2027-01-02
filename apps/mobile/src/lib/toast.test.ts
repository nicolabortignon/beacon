// @vitest-environment jsdom
// The rule for "Try again" on a failed action's toast (as on the web: never after a refusal, 4xx),
// the failure's words on one line, and the hook that shows it, with the kit's toasts as a stand-in.

import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiError } from './api';
import { TRY_AGAIN, failureText, isClientError, systemConfirmsCopy, tryAgain, useShowFailure } from './toast';

const kit = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('@beacon/ui-native', () => ({ useShowToast: () => kit.showToast }));

const http = (status: number, code: Extract<ApiError, { kind: 'http' }>['code'] = null): ApiError => ({
  kind: 'http',
  status,
  code,
  title: null,
  detail: null,
  fieldErrors: [],
  retryAfterSeconds: null,
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('isClientError', () => {
  it('is true for the server’s refusals, 4xx, only', () => {
    expect(isClientError(http(400, 'validation_failed'))).toBe(true);
    expect(isClientError(http(403, 'forbidden'))).toBe(true);
    expect(isClientError(http(404, 'not_found'))).toBe(true);
    expect(isClientError(http(429, 'rate_limited'))).toBe(true);
    expect(isClientError(http(500))).toBe(false);
    expect(isClientError(http(503))).toBe(false);
    expect(isClientError({ kind: 'network' })).toBe(false);
    expect(isClientError({ kind: 'timeout' })).toBe(false);
    expect(isClientError({ kind: 'invalid-response', status: 200 })).toBe(false);
  });
});

describe('tryAgain', () => {
  it('offers "Try again" when Beacon couldn’t be reached, took too long or had a problem of its own', () => {
    const retry = vi.fn();
    for (const error of [{ kind: 'network' }, { kind: 'timeout' }, http(500), http(502), http(503)] satisfies ApiError[]) {
      expect(tryAgain(error, retry)).toEqual({ actionLabel: TRY_AGAIN, onAction: retry });
    }
    expect(TRY_AGAIN).toBe('Try again');
  });

  it('offers nothing after a refusal, as asking again gets the same answer', () => {
    const retry = vi.fn();
    expect(tryAgain(http(403, 'forbidden'), retry)).toBeUndefined();
    expect(tryAgain(http(409, 'pin_limit'), retry)).toBeUndefined();
    expect(tryAgain(http(429, 'rate_limited'), retry)).toBeUndefined();
  });

  it('asks again through the action', () => {
    const retry = vi.fn();
    tryAgain({ kind: 'network' }, retry)?.onAction?.();
    expect(retry).toHaveBeenCalledOnce();
  });
});

describe('failureText', () => {
  it('puts what didn’t happen, then why, on one line', () => {
    expect(failureText({ title: 'The post wasn’t pinned', message: 'Unpin one first.' })).toBe('The post wasn’t pinned. Unpin one first.');
  });

  it('adds no second full stop', () => {
    expect(failureText({ title: 'A chat with Ana couldn’t be started.', message: 'Try again.' })).toBe('A chat with Ana couldn’t be started. Try again.');
  });

  it('says nothing when there’s nothing to say', () => {
    expect(failureText(null)).toBeNull();
  });
});

describe('useShowFailure', () => {
  const showFailure = () => renderHook(() => useShowFailure()).result.current;

  it('shows a negative toast saying what didn’t happen and why, with "Try again" that asks again', () => {
    const retry = vi.fn();
    showFailure()('The post wasn’t pinned', { kind: 'network' }, retry);
    expect(kit.showToast).toHaveBeenCalledWith('negative', "The post wasn’t pinned. Can't reach the server. Check your connection, then try again.", {
      actionLabel: 'Try again',
      onAction: retry,
    });
    kit.showToast.mock.calls[0]?.[2]?.onAction();
    expect(retry).toHaveBeenCalledOnce();
  });

  it('offers no "Try again" after a refusal', () => {
    showFailure()('The post wasn’t pinned', http(409, 'pin_limit'), vi.fn());
    expect(kit.showToast).toHaveBeenCalledWith('negative', 'The post wasn’t pinned. This group already has 3 pinned posts. Unpin one first, then try again.', undefined);
  });

  it('offers no "Try again" when the action can’t be repeated', () => {
    showFailure()('Your reaction wasn’t saved', http(503));
    expect(kit.showToast).toHaveBeenCalledWith('negative', "Your reaction wasn’t saved. The server isn't available right now. Try again in a few minutes.", undefined);
  });

  it('shows nothing once the session has ended, as sign-in is already showing', () => {
    showFailure()('The post wasn’t pinned', http(401, 'unauthorized'), vi.fn());
    expect(kit.showToast).not.toHaveBeenCalled();
  });
});

describe('systemConfirmsCopy', () => {
  it('is true on Android 13 and later, which show what was copied themselves', () => {
    expect(systemConfirmsCopy('android', 33)).toBe(true);
    expect(systemConfirmsCopy('android', 35)).toBe(true);
    expect(systemConfirmsCopy('android', 32)).toBe(false);
    expect(systemConfirmsCopy('ios', '18.2')).toBe(false);
  });
});
