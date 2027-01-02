import {ApiError} from '@beacon/api';
import type {ApiErrorCode, ApiProblem} from '@beacon/core';

/** Methods that change state. Cookie-authenticated requests with these must name the client. */
export const UNSAFE_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * A response with an error status from Beacon's API, with the problem details the server sent
 * (RFC 9457 plus Beacon's `code`). It is an `ApiError`, so the query client's retry rules apply.
 */
export class ApiProblemError extends ApiError {
  readonly problem: ApiProblem | undefined;
  /** For 429 and 503 responses: how many seconds to wait, from the `Retry-After` header. */
  readonly retryAfterSeconds: number | undefined;

  constructor(status: number, problem?: ApiProblem, retryAfterSeconds?: number) {
    super(status, problem);
    this.problem = problem;
    this.retryAfterSeconds = retryAfterSeconds;
  }

  get code(): ApiErrorCode | undefined {
    return this.problem?.code;
  }

  /** Field errors of a `validation_failed` problem, keyed by field name. */
  get fieldErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    for (const {field, message} of this.problem?.errors ?? []) {
      errors[field] ??= message;
    }
    return errors;
  }

  /**
   * The field errors for `fields` only: a form can show errors only on the fields it has, and
   * must say something else about the rest.
   */
  fieldErrorsIn(fields: readonly string[]): Record<string, string> {
    return Object.fromEntries(
      Object.entries(this.fieldErrors).filter(([field]) => fields.includes(field))
    );
  }
}

/** The problem the server answered with, if `error` came from an API response. */
export function problemOf(error: unknown): ApiProblemError | undefined {
  return error instanceof ApiProblemError ? error : undefined;
}

/**
 * Whether the server refused the request (a 4xx status): asking again with the same request would
 * get the same answer, unlike when Beacon couldn't be reached or failed itself.
 */
export function isClientError(error: unknown): boolean {
  return error instanceof ApiError && error.status >= 400 && error.status < 500;
}

/** Whether `error` means the request had no valid session (HTTP 401). */
export function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

/** Reads `Retry-After`, which is either a number of seconds or an HTTP date. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (value === null || value.trim() === '') return undefined;
  if (/^\d+$/.test(value.trim())) return Number(value.trim());
  const date = Date.parse(value);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, Math.ceil((date - now) / 1000));
}
