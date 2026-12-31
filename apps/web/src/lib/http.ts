import {ApiError} from '@beacon/api';
import {type ApiErrorCode, type ApiProblem, CLIENT_HEADER} from '@beacon/core';

/** Path of Beacon's JSON API on the server that serves this app. */
export const API_BASE = '/api/v1';

/** Methods that change state. Cookie-authenticated requests with these must name the client. */
export const UNSAFE_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface ApiRequestOptions {
  method?: HttpMethod;
  /** Sent as JSON. */
  body?: unknown;
  /** Query parameters. Empty values (undefined, null or '') are left out. */
  query?: Record<string, string | number | null | undefined>;
  /** Extra request headers, such as `Idempotency-Key`. */
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

/**
 * A response with an error status from Beacon's API, with the problem details the server sent
 * (RFC 9457 plus Beacon's `code`). It is an `ApiError`, so the query client's retry rules apply.
 */
export class ApiProblemError extends ApiError {
  readonly problem: ApiProblem | undefined;
  /** For 429 responses: how many seconds to wait, from the `Retry-After` header. */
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

function isJson(response: Response): boolean {
  return /\bjson\b/i.test(response.headers.get('content-type') ?? '');
}

async function readProblem(response: Response): Promise<ApiProblem | undefined> {
  if (!isJson(response)) return undefined;
  try {
    const body: unknown = await response.json();
    return typeof body === 'object' && body !== null ? (body as ApiProblem) : undefined;
  } catch {
    return undefined;
  }
}

function buildUrl(path: string, query: ApiRequestOptions['query']): string {
  const url = new URL(`${API_BASE}${path}`, window.location.origin);
  for (const [name, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null && value !== '') {
      url.searchParams.set(name, String(value));
    }
  }
  return url.href;
}

/**
 * Calls Beacon's API (`path` is relative to /api/v1). Every request from the web app goes through
 * here, so that:
 * - the session cookie is sent (same origin) and unsafe methods carry `X-Beacon-Client: web`,
 *   which the server requires of cookie-authenticated POST, PUT, PATCH and DELETE (CSRF guard);
 * - bodies are sent as JSON, and JSON responses are parsed (204 resolves with `undefined`);
 * - error statuses reject with an `ApiProblemError`. Network failures reject with fetch's error.
 */
export async function apiFetch<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET';
  const headers = new Headers({...options.headers, Accept: 'application/json'});
  if (UNSAFE_METHODS.has(method)) headers.set(CLIENT_HEADER, 'web');
  let body: string | undefined;
  if (options.body !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(options.body);
  }

  const response = await globalThis.fetch(
    new Request(buildUrl(path, options.query), {
      method,
      headers,
      body,
      credentials: 'same-origin',
      signal: options.signal
    })
  );

  if (!response.ok) {
    throw new ApiProblemError(
      response.status,
      await readProblem(response),
      response.status === 429 ? parseRetryAfter(response.headers.get('Retry-After')) : undefined
    );
  }
  if (response.status === 204 || !isJson(response)) return undefined as T;
  return (await response.json()) as T;
}
