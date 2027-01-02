// The one way the app calls the Beacon API (`/api/v1`). It sends the session token as a bearer,
// never uses cookies, applies a time limit and turns every outcome into a typed result, so screens
// never see raw responses or exceptions. Pure apart from the injected fetch, so it runs in Node tests.

import type { ApiErrorCode } from '@beacon/core';

export const API_TIMEOUT_MS = 15_000;
export const API_PREFIX = '/api/v1';

/** Every code in the contract. A `Record` so the compiler flags codes added to `@beacon/core`. */
const KNOWN_CODES: Readonly<Record<ApiErrorCode, true>> = {
  unauthorized: true,
  invalid_credentials: true,
  setup_required: true,
  setup_completed: true,
  invalid_setup_token: true,
  invite_invalid: true,
  invite_expired: true,
  weak_password: true,
  email_taken: true,
  forbidden: true,
  not_found: true,
  rate_limited: true,
  validation_failed: true,
  group_archived: true,
  last_admin: true,
  company_group: true,
  privacy_widening: true,
  pin_limit: true,
  poll_closed: true,
  upload_too_large: true,
  storage_full: true,
  busy: true,
  sample_data_busy: true,
  sample_data_exists: true,
  announcement_exists: true,
  announcement_limit: true,
  announcement_ended: true,
  last_owner: true,
  saved_limit: true,
  content_removed: true,
  case_resolved: true,
  required_group: true,
  password_changed: true,
  reset_link_invalid: true,
};
const ERROR_CODES: ReadonlySet<string> = new Set(Object.keys(KNOWN_CODES));

export interface FieldError {
  readonly field: string;
  readonly message: string;
}

export type ApiError =
  /** The server answered with an error status. `code` is set when the body was Beacon problem+json. */
  | {
      readonly kind: 'http';
      readonly status: number;
      readonly code: ApiErrorCode | null;
      readonly title: string | null;
      readonly detail: string | null;
      /** Per-field problems from `validation_failed`. */
      readonly fieldErrors: readonly FieldError[];
      /** From the `Retry-After` header (429, 503), in seconds. */
      readonly retryAfterSeconds: number | null;
    }
  /** No answer: offline, wrong address, DNS or TLS failure. */
  | { readonly kind: 'network' }
  /** No answer within the time limit. */
  | { readonly kind: 'timeout' }
  /** The caller cancelled the request, for example because the screen closed. */
  | { readonly kind: 'aborted' }
  /** A success status, but not with the body this endpoint returns. */
  | { readonly kind: 'invalid-response'; readonly status: number };

export type ApiResult<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: ApiError };

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface ApiRequestInit {
  readonly method: HttpMethod;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly signal: AbortSignal;
  /** The API is authenticated by the bearer token alone: cookies are never sent or stored. */
  readonly credentials: 'omit';
}

/** The subset of a fetch `Response` this module reads. */
export interface ApiResponseLike {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export type ApiFetch = (url: string, init: ApiRequestInit) => Promise<ApiResponseLike>;

export interface ApiClientOptions {
  /** Server origin from `normalizeServerUrl`, e.g. `https://beacon.example.com`. */
  readonly baseUrl: string;
  /** Session token, sent as `Authorization: Bearer`. Omit it for public endpoints such as sign-in. */
  readonly token?: string | null;
  /**
   * Called when the server rejects the token (see `endsSession`), with the token that was
   * rejected, so a request that was sent before a new sign-in can't end the new session, and the
   * answer's code, which says why: `password_changed` when a password change or reset ended it.
   */
  readonly onUnauthorized?: (rejectedToken: string, code: ApiErrorCode | null) => void;
  /** Describes this app and device; shown in the person's list of signed-in devices. */
  readonly userAgent?: string;
  readonly fetch?: ApiFetch;
  readonly timeoutMs?: number;
  /** Clock for `Retry-After` dates; defaults to `Date.now`. */
  readonly now?: () => number;
}

export interface RequestOptions<T> {
  /** Sent as JSON. */
  readonly body?: unknown;
  /** Added to the URL; `null`, `undefined` and empty strings are left out. */
  readonly query?: Readonly<Record<string, string | number | null | undefined>>;
  /**
   * Extra request headers, such as `Idempotency-Key`. They can't replace the ones this module
   * sets (`Accept`, `Content-Type`, `Authorization`, `User-Agent`).
   */
  readonly headers?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  /**
   * Checks a success body; returning `undefined` turns the result into `invalid-response`. It's told
   * the status too, for endpoints whose answers differ only by it (a report: `201` new, `200` already made).
   */
  readonly parse?: ParseAnswer<T>;
}

/** Reads a success body (and its status) into what the caller wants, or undefined when it's malformed. */
export type ParseAnswer<T> = (data: unknown, status: number) => T | undefined;

/** An answer to a request made outside `request`, with its body already read. */
export interface ApiAnswer {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  readonly text: string;
}

export interface ApiClient {
  readonly baseUrl: string;
  /** True when requests carry a session token. */
  readonly authenticated: boolean;
  request<T>(method: HttpMethod, path: string, options?: RequestOptions<T>): Promise<ApiResult<T>>;
  /**
   * The headers `request` sends to authenticate and identify itself (`Authorization`, `User-Agent`),
   * for transfers the platform makes itself: image loads, uploads and downloads. Only ever send
   * them to this client's server.
   */
  readonly authHeaders: Readonly<Record<string, string>>;
  /**
   * Reads the answer to such a transfer exactly as `request` reads its own: the body checked by
   * `parse`, problem+json errors, `Retry-After`, and a rejected token ending the session.
   */
  readResponse<T>(answer: ApiAnswer, parse?: ParseAnswer<T>): ApiResult<T>;
}

export function createApiClient(options: ApiClientOptions): ApiClient {
  const { baseUrl, onUnauthorized, userAgent, timeoutMs = API_TIMEOUT_MS } = options;
  const token = options.token ?? null;
  const fetchImpl: ApiFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const now = options.now ?? Date.now;
  const authHeaders: Record<string, string> = {};
  if (token !== null) authHeaders.Authorization = `Bearer ${token}`;
  if (userAgent !== undefined) authHeaders['User-Agent'] = userAgent;

  function readResponse<T>({ status, headers, text }: ApiAnswer, parse?: ParseAnswer<T>): ApiResult<T> {
    if (status >= 200 && status < 300) {
      const data = text === '' ? undefined : parseJson(text);
      if (text !== '' && data === undefined) return failure({ kind: 'invalid-response', status });
      if (parse === undefined) return { ok: true, data: data as T };
      const parsed = parse(data, status);
      return parsed === undefined ? failure({ kind: 'invalid-response', status }) : { ok: true, data: parsed };
    }

    const error: Extract<ApiError, { kind: 'http' }> = {
      kind: 'http',
      status,
      ...parseProblem(parseJson(text)),
      retryAfterSeconds: parseRetryAfter(headers.get('Retry-After'), now()),
    };
    if (token !== null && endsSession(error)) onUnauthorized?.(token, error.code);
    return failure(error);
  }

  async function request<T>(method: HttpMethod, path: string, requestOptions: RequestOptions<T> = {}): Promise<ApiResult<T>> {
    const { body, query, signal, parse } = requestOptions;
    if (isAborted(signal)) return failure({ kind: 'aborted' });

    const headers: Record<string, string> = { ...extraHeaders(requestOptions.headers), Accept: 'application/json', ...authHeaders };
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel);

    try {
      let response: ApiResponseLike;
      let text: string;
      try {
        response = await fetchImpl(apiUrl(baseUrl, path, query), {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: controller.signal,
          credentials: 'omit',
        });
        text = await response.text();
      } catch {
        if (isAborted(signal)) return failure({ kind: 'aborted' });
        return failure(timedOut ? { kind: 'timeout' } : { kind: 'network' });
      }
      // A caller that has moved on never receives data.
      if (isAborted(signal)) return failure({ kind: 'aborted' });
      return readResponse({ status: response.status, headers: response.headers, text }, parse);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  }

  return { baseUrl, authenticated: token !== null, request, authHeaders, readResponse };
}

/**
 * True when the server rejected the session token: a 401 with code `unauthorized` or
 * `password_changed` (a password change or reset ended it), or with no problem body (a proxy).
 * Other 401 codes, such as wrong sign-in details, don't end a session.
 */
export function endsSession(error: ApiError): boolean {
  return (
    error.kind === 'http' &&
    error.status === 401 &&
    (error.code === 'unauthorized' || error.code === 'password_changed' || error.code === null)
  );
}

/**
 * True when Beacon itself gave this answer: its problem body carries the code. A proxy, firewall or
 * maintenance page can send the same status without it, and that says nothing about the request.
 */
export function isProblem(error: ApiError, code: ApiErrorCode): boolean {
  return error.kind === 'http' && error.code === code;
}

/** `https://host` + `/api/v1` + path + query string. */
export function apiUrl(baseUrl: string, path: string, query?: RequestOptions<unknown>['query']): string {
  const params = Object.entries(query ?? {}).flatMap(([key, value]) =>
    value === undefined || value === null || value === '' ? [] : [`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`],
  );
  return `${baseUrl.replace(/\/+$/, '')}${API_PREFIX}${path}${params.length > 0 ? `?${params.join('&')}` : ''}`;
}

interface ParsedProblem {
  readonly code: ApiErrorCode | null;
  readonly title: string | null;
  readonly detail: string | null;
  readonly fieldErrors: readonly FieldError[];
}

/** Reads RFC 9457 problem details with Beacon's `code` and `errors` extensions; tolerates any body. */
export function parseProblem(body: unknown): ParsedProblem {
  if (!isRecord(body)) return { code: null, title: null, detail: null, fieldErrors: [] };
  const { code, title, detail, errors } = body;
  return {
    code: typeof code === 'string' && ERROR_CODES.has(code) ? (code as ApiErrorCode) : null,
    title: typeof title === 'string' ? title : null,
    detail: typeof detail === 'string' ? detail : null,
    fieldErrors: Array.isArray(errors)
      ? errors.flatMap((entry: unknown) =>
          isRecord(entry) && typeof entry.field === 'string' && typeof entry.message === 'string'
            ? [{ field: entry.field, message: entry.message }]
            : [],
        )
      : [],
  };
}

/** `Retry-After` as seconds from now: either delay-seconds or an HTTP date. */
export function parseRetryAfter(value: string | null, nowMs: number): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return null;
  return Math.max(0, Math.ceil((date - nowMs) / 1000));
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Names this module sets itself, compared case-insensitively. */
const RESERVED_HEADERS: ReadonlySet<string> = new Set(['accept', 'content-type', 'authorization', 'user-agent']);

function extraHeaders(headers: Readonly<Record<string, string>> | undefined): Record<string, string> {
  return Object.fromEntries(Object.entries(headers ?? {}).filter(([name]) => !RESERVED_HEADERS.has(name.toLowerCase())));
}

/** Read through a function, because the signal can change across awaits. */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function failure(error: ApiError): { readonly ok: false; readonly error: ApiError } {
  return { ok: false, error };
}
