import type {ApiErrorCode} from '@beacon/core';
import {formatWait} from './format';
import {problemOf} from './http';

export const OFFLINE_MESSAGE = 'Beacon couldn’t be reached. Check your connection and try again.';

/**
 * A sentence explaining why a request failed, for an inline alert or a toast. `messages` gives
 * the page's own wording for the codes it expects.
 */
export function errorMessage(
  error: unknown,
  messages: Partial<Record<ApiErrorCode, string>> = {}
): string {
  const problem = problemOf(error);
  if (!problem) return OFFLINE_MESSAGE;
  const code = problem.code;
  const own = code ? messages[code] : undefined;
  if (own) return own;
  switch (code) {
    case 'rate_limited':
      return `Too many attempts. Try again ${formatWait(problem.retryAfterSeconds)}.`;
    case 'forbidden':
      return 'You don’t have permission to do that.';
    case 'validation_failed':
      return 'Some details need correcting. Check the highlighted fields.';
    default:
      return problem.status >= 500
        ? 'Beacon ran into a problem. Try again in a moment.'
        : 'Something went wrong. Try again.';
  }
}
