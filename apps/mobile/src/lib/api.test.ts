import { describe, expect, it, vi } from 'vitest';
import { apiUrl, createApiClient, endsSession, isProblem, parseRetryAfter, type ApiError, type ApiFetch, type ApiRequestInit } from './api';

interface FakeAnswer {
  status: number;
  /** An object is sent as JSON; a string as is. */
  body?: unknown;
  headers?: Record<string, string>;
}

function fakeFetch(answer: FakeAnswer | ((url: string, init: ApiRequestInit) => FakeAnswer)) {
  return vi.fn<ApiFetch>(async (url, init) => {
    const { status, body, headers = {} } = typeof answer === 'function' ? answer(url, init) : answer;
    const lower = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
    return {
      status,
      headers: { get: (name: string) => lower[name.toLowerCase()] ?? null },
      text: async () => (body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)),
    };
  });
}

const BASE = 'https://beacon.example.com';

describe('createApiClient', () => {
  it('sends the bearer token, accepts JSON, identifies the app and never uses cookies', async () => {
    const fetch = fakeFetch({ status: 200, body: { items: [] } });
    const api = createApiClient({ baseUrl: BASE, token: 'tok_123', userAgent: 'Beacon/0.0.2 (iOS 18.2; iPhone)', fetch });

    const result = await api.request('GET', '/me/sessions');

    expect(result).toEqual({ ok: true, data: { items: [] } });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://beacon.example.com/api/v1/me/sessions');
    expect(init).toMatchObject({
      method: 'GET',
      credentials: 'omit',
      headers: { Accept: 'application/json', Authorization: 'Bearer tok_123', 'User-Agent': 'Beacon/0.0.2 (iOS 18.2; iPhone)' },
    });
    expect(init.body).toBeUndefined();
    expect(init.headers).not.toHaveProperty('Content-Type');
  });

  it('sends no Authorization header without a token', async () => {
    const fetch = fakeFetch({ status: 200, body: {} });
    const api = createApiClient({ baseUrl: BASE, fetch });
    expect(api.authenticated).toBe(false);
    await api.request('POST', '/auth/login', { body: { email: 'a@example.com' } });
    expect(fetch.mock.calls[0]![1].headers).not.toHaveProperty('Authorization');
  });

  it('serialises a body as JSON', async () => {
    const fetch = fakeFetch({ status: 200, body: { id: 'u1' } });
    const api = createApiClient({ baseUrl: BASE, token: 't', fetch });
    await api.request('PATCH', '/users/me', { body: { displayName: 'Ada' } });
    const init = fetch.mock.calls[0]![1];
    expect(init.body).toBe('{"displayName":"Ada"}');
    expect(init.headers['Content-Type']).toBe('application/json');
  });

  it('treats 204 and empty bodies as success without data', async () => {
    const api = createApiClient({ baseUrl: BASE, token: 't', fetch: fakeFetch({ status: 204 }) });
    expect(await api.request('DELETE', '/me/sessions/s1')).toEqual({ ok: true, data: undefined });
  });

  it('reports a success status with a body that is not JSON as an invalid response', async () => {
    const api = createApiClient({ baseUrl: BASE, fetch: fakeFetch({ status: 200, body: '<html>captive portal</html>' }) });
    expect(await api.request('GET', '/auth/session')).toEqual({ ok: false, error: { kind: 'invalid-response', status: 200 } });
  });

  it('uses parse to reject bodies of the wrong shape', async () => {
    const api = createApiClient({ baseUrl: BASE, fetch: fakeFetch({ status: 200, body: { nope: true } }) });
    const parse = (data: unknown) => (typeof data === 'object' && data !== null && 'items' in data ? data : undefined);
    expect(await api.request('GET', '/users', { parse })).toEqual({ ok: false, error: { kind: 'invalid-response', status: 200 } });
  });

  it('tells parse the success status, for endpoints whose answers differ only by it', async () => {
    const parse = (data: unknown, status: number) => ({ data, created: status === 201 });
    const created = createApiClient({ baseUrl: BASE, fetch: fakeFetch({ status: 201, body: { id: 'r1' } }) });
    expect(await created.request('POST', '/posts/p1/report', { parse })).toEqual({ ok: true, data: { data: { id: 'r1' }, created: true } });
    const existing = createApiClient({ baseUrl: BASE, fetch: fakeFetch({ status: 200, body: { id: 'r1' } }) });
    expect(await existing.request('POST', '/posts/p1/report', { parse })).toEqual({ ok: true, data: { data: { id: 'r1' }, created: false } });
  });

  it('maps problem+json to a typed error with the code, detail and field errors', async () => {
    const fetch = fakeFetch({
      status: 422,
      headers: { 'Content-Type': 'application/problem+json' },
      body: {
        type: 'about:blank',
        title: 'Validation failed',
        status: 422,
        detail: 'Some fields are invalid.',
        code: 'validation_failed',
        errors: [{ field: 'displayName', message: 'Enter a name.' }, { field: 7 }, 'junk'],
      },
    });
    const api = createApiClient({ baseUrl: BASE, token: 't', fetch });
    expect(await api.request('PATCH', '/users/me', { body: {} })).toEqual({
      ok: false,
      error: {
        kind: 'http',
        status: 422,
        code: 'validation_failed',
        title: 'Validation failed',
        detail: 'Some fields are invalid.',
        fieldErrors: [{ field: 'displayName', message: 'Enter a name.' }],
        retryAfterSeconds: null,
      },
    });
  });

  it('knows the codes groups and posts answer with', async () => {
    for (const code of ['group_archived', 'last_admin', 'company_group', 'privacy_widening', 'pin_limit']) {
      const api = createApiClient({ baseUrl: BASE, fetch: fakeFetch({ status: 409, body: { code, title: 'Conflict' } }) });
      expect(await api.request('POST', '/groups')).toMatchObject({ ok: false, error: { kind: 'http', status: 409, code } });
    }
  });

  it('knows the codes polls and uploads answer with', async () => {
    for (const [status, code] of [
      [409, 'poll_closed'],
      [413, 'upload_too_large'],
      [507, 'storage_full'],
      [503, 'busy'],
    ] as const) {
      const api = createApiClient({ baseUrl: BASE, fetch: fakeFetch({ status, body: { code, title: 'Refused' } }) });
      expect(await api.request('POST', '/uploads')).toMatchObject({ ok: false, error: { kind: 'http', status, code } });
    }
  });

  it('knows the code leaving a required group answers with', async () => {
    const api = createApiClient({ baseUrl: BASE, fetch: fakeFetch({ status: 409, body: { code: 'required_group', title: 'Conflict' } }) });
    expect(await api.request('DELETE', '/groups/g-1/members/u-1')).toMatchObject({
      ok: false,
      error: { kind: 'http', status: 409, code: 'required_group' },
    });
  });

  it('knows the code saving a post answers with at the limit', async () => {
    const api = createApiClient({ baseUrl: BASE, fetch: fakeFetch({ status: 409, body: { code: 'saved_limit', title: 'Conflict' } }) });
    expect(await api.request('PUT', '/posts/p-1/save')).toMatchObject({ ok: false, error: { kind: 'http', status: 409, code: 'saved_limit' } });
  });

  it('keeps the status but no code for unknown codes and non-JSON error pages', async () => {
    const unknown = createApiClient({ baseUrl: BASE, fetch: fakeFetch({ status: 400, body: { code: 'something_new', title: 'New' } }) });
    expect(await unknown.request('GET', '/users')).toMatchObject({ ok: false, error: { kind: 'http', status: 400, code: null, title: 'New' } });

    const proxy = createApiClient({ baseUrl: BASE, fetch: fakeFetch({ status: 502, body: '<h1>Bad gateway</h1>' }) });
    expect(await proxy.request('GET', '/users')).toMatchObject({ ok: false, error: { kind: 'http', status: 502, code: null, fieldErrors: [] } });
  });

  it('sends extra headers such as Idempotency-Key, but never lets them replace its own', async () => {
    const fetch = fakeFetch({ status: 201, body: {} });
    const api = createApiClient({ baseUrl: BASE, token: 'tok', fetch });
    await api.request('POST', '/groups/g/posts', {
      body: { body: 'Hello' },
      headers: { 'Idempotency-Key': 'key-1', authorization: 'Bearer other', Accept: 'text/html' },
    });
    const { headers } = fetch.mock.calls[0]![1];
    expect(headers).toEqual({
      'Idempotency-Key': 'key-1',
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: 'Bearer tok',
    });
  });

  it('reads Retry-After from rate-limited answers', async () => {
    const api = createApiClient({
      baseUrl: BASE,
      fetch: fakeFetch({ status: 429, headers: { 'Retry-After': '42' }, body: { code: 'rate_limited', title: 'Too many requests', status: 429 } }),
    });
    expect(await api.request('POST', '/auth/login', { body: {} })).toMatchObject({
      ok: false,
      error: { kind: 'http', status: 429, code: 'rate_limited', retryAfterSeconds: 42 },
    });
  });

  describe('401 handling', () => {
    it('reports a rejected token, with the token that was sent and the code', async () => {
      const onUnauthorized = vi.fn();
      const api = createApiClient({
        baseUrl: BASE,
        token: 'old-token',
        onUnauthorized,
        fetch: fakeFetch({ status: 401, body: { code: 'unauthorized', title: 'Unauthorized', status: 401 } }),
      });
      const result = await api.request('GET', '/auth/session');
      expect(result).toMatchObject({ ok: false, error: { kind: 'http', status: 401, code: 'unauthorized' } });
      expect(onUnauthorized).toHaveBeenCalledExactlyOnceWith('old-token', 'unauthorized');
    });

    it('says when a password change or reset ended the session', async () => {
      const onUnauthorized = vi.fn();
      const api = createApiClient({
        baseUrl: BASE,
        token: 'old-token',
        onUnauthorized,
        fetch: fakeFetch({ status: 401, body: { code: 'password_changed', title: 'Unauthorized', status: 401 } }),
      });
      await api.request('GET', '/users');
      expect(onUnauthorized).toHaveBeenCalledExactlyOnceWith('old-token', 'password_changed');
    });

    it('also treats a 401 without a problem body as a rejected token, without a code', async () => {
      const onUnauthorized = vi.fn();
      const api = createApiClient({ baseUrl: BASE, token: 't', onUnauthorized, fetch: fakeFetch({ status: 401 }) });
      await api.request('GET', '/users');
      expect(onUnauthorized).toHaveBeenCalledWith('t', null);
    });

    it('does not end the session for other 401 codes or unauthenticated requests', async () => {
      const onUnauthorized = vi.fn();
      const wrongPassword = fakeFetch({ status: 401, body: { code: 'invalid_credentials', status: 401 } });
      await createApiClient({ baseUrl: BASE, token: 't', onUnauthorized, fetch: wrongPassword }).request('POST', '/auth/login');
      await createApiClient({ baseUrl: BASE, onUnauthorized, fetch: fakeFetch({ status: 401 }) }).request('GET', '/auth/session');
      expect(onUnauthorized).not.toHaveBeenCalled();
    });

    it('does not report 403', async () => {
      const onUnauthorized = vi.fn();
      const api = createApiClient({ baseUrl: BASE, token: 't', onUnauthorized, fetch: fakeFetch({ status: 403, body: { code: 'forbidden' } }) });
      expect(await api.request('GET', '/invites')).toMatchObject({ ok: false, error: { status: 403, code: 'forbidden' } });
      expect(onUnauthorized).not.toHaveBeenCalled();
    });
  });

  describe('failures without an answer', () => {
    it('reports a failed request as a network error', async () => {
      const api = createApiClient({
        baseUrl: BASE,
        fetch: async () => Promise.reject(new TypeError('Network request failed')),
      });
      expect(await api.request('GET', '/users')).toEqual({ ok: false, error: { kind: 'network' } });
    });

    it('reports a body that fails to arrive as a network error', async () => {
      const api = createApiClient({
        baseUrl: BASE,
        fetch: async () => ({ status: 200, headers: { get: () => null }, text: async () => Promise.reject(new Error('reset')) }),
      });
      expect(await api.request('GET', '/users')).toEqual({ ok: false, error: { kind: 'network' } });
    });

    it('gives up after the time limit', async () => {
      const hang: ApiFetch = (_url, init) =>
        new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
      const api = createApiClient({ baseUrl: BASE, fetch: hang, timeoutMs: 5 });
      expect(await api.request('GET', '/users')).toEqual({ ok: false, error: { kind: 'timeout' } });
    });

    it('does not call fetch when the caller has already cancelled', async () => {
      const fetch = fakeFetch({ status: 200, body: {} });
      const controller = new AbortController();
      controller.abort();
      const result = await createApiClient({ baseUrl: BASE, fetch }).request('GET', '/users', { signal: controller.signal });
      expect(result).toEqual({ ok: false, error: { kind: 'aborted' } });
      expect(fetch).not.toHaveBeenCalled();
    });

    it('reports a request cancelled in flight as aborted, even if the answer arrives', async () => {
      const controller = new AbortController();
      const fetch = fakeFetch(() => {
        controller.abort();
        return { status: 200, body: { items: [] } };
      });
      const result = await createApiClient({ baseUrl: BASE, fetch }).request('GET', '/users', { signal: controller.signal });
      expect(result).toEqual({ ok: false, error: { kind: 'aborted' } });
    });
  });
});

describe('transfers the client does not send itself (uploads, downloads, image loads)', () => {
  const answer = (status: number, body = '', headers: Record<string, string> = {}) => ({
    status,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
    text: body,
  });

  it('offers the headers that authenticate and identify a request', () => {
    const api = createApiClient({ baseUrl: BASE, token: 'tok_123', userAgent: 'Beacon/0.0.4 (iOS 18.2; iPhone)' });
    expect(api.authHeaders).toEqual({ Authorization: 'Bearer tok_123', 'User-Agent': 'Beacon/0.0.4 (iOS 18.2; iPhone)' });
    expect(createApiClient({ baseUrl: BASE }).authHeaders).toEqual({});
  });

  it('reads their answers as request does: JSON bodies, checked by parse', () => {
    const api = createApiClient({ baseUrl: BASE, token: 't' });
    const parse = (data: unknown) => (typeof data === 'object' && data !== null && 'id' in data ? (data as { id: string }) : undefined);
    expect(api.readResponse(answer(201, '{"id":"m1"}'), parse)).toEqual({ ok: true, data: { id: 'm1' } });
    expect(api.readResponse(answer(201, '{"nope":1}'), parse)).toEqual({ ok: false, error: { kind: 'invalid-response', status: 201 } });
    expect(api.readResponse(answer(200, '<html>portal</html>'), parse)).toEqual({ ok: false, error: { kind: 'invalid-response', status: 200 } });
    expect(api.readResponse(answer(204))).toEqual({ ok: true, data: undefined });
  });

  it('turns problem+json and Retry-After into a typed error', () => {
    const api = createApiClient({ baseUrl: BASE, token: 't' });
    const problem = JSON.stringify({ code: 'validation_failed', status: 422, errors: [{ field: 'file', message: 'This image couldn’t be read. Try another file.' }] });
    expect(api.readResponse(answer(422, problem))).toEqual({
      ok: false,
      error: {
        kind: 'http',
        status: 422,
        code: 'validation_failed',
        title: null,
        detail: null,
        fieldErrors: [{ field: 'file', message: 'This image couldn’t be read. Try another file.' }],
        retryAfterSeconds: null,
      },
    });
    expect(api.readResponse(answer(429, '', { 'retry-after': '12' }))).toMatchObject({ ok: false, error: { status: 429, retryAfterSeconds: 12 } });
    expect(api.readResponse(answer(413))).toMatchObject({ ok: false, error: { kind: 'http', status: 413, code: null } });
  });

  it('ends the session when the server rejects the token', () => {
    const onUnauthorized = vi.fn();
    const api = createApiClient({ baseUrl: BASE, token: 'old-token', onUnauthorized });
    api.readResponse(answer(401, '{"code":"unauthorized","status":401}'));
    expect(onUnauthorized).toHaveBeenCalledExactlyOnceWith('old-token', 'unauthorized');
  });
});

describe('apiUrl', () => {
  it('joins the origin, version prefix, path and query, leaving out empty values', () => {
    expect(apiUrl('https://beacon.example.com/', '/users', { q: 'ada lovelace', cursor: null, limit: 25, extra: '' })).toBe(
      'https://beacon.example.com/api/v1/users?q=ada%20lovelace&limit=25',
    );
    expect(apiUrl('http://192.168.1.103:8100', '/auth/session')).toBe('http://192.168.1.103:8100/api/v1/auth/session');
  });
});

describe('parseRetryAfter', () => {
  const now = Date.parse('2026-12-30T12:00:00Z');

  it('reads delay-seconds and HTTP dates', () => {
    expect(parseRetryAfter('30', now)).toBe(30);
    expect(parseRetryAfter('Wed, 30 Dec 2026 12:01:30 GMT', now)).toBe(90);
    expect(parseRetryAfter('Wed, 30 Dec 2026 11:00:00 GMT', now)).toBe(0);
  });

  it('ignores missing or malformed values', () => {
    expect(parseRetryAfter(null, now)).toBeNull();
    expect(parseRetryAfter('  ', now)).toBeNull();
    expect(parseRetryAfter('soon', now)).toBeNull();
  });
});

describe('endsSession', () => {
  const http = (status: number, code: Extract<ApiError, { kind: 'http' }>['code']): ApiError => ({
    kind: 'http',
    status,
    code,
    title: null,
    detail: null,
    fieldErrors: [],
    retryAfterSeconds: null,
  });

  it('is true for a 401 that rejects the token, with or without a problem body', () => {
    expect(endsSession(http(401, 'unauthorized'))).toBe(true);
    expect(endsSession(http(401, null))).toBe(true);
  });

  it('is true when a password change or reset ended the session', () => {
    expect(endsSession(http(401, 'password_changed'))).toBe(true);
  });

  it('is false for wrong sign-in details, other statuses and failures without an answer', () => {
    expect(endsSession(http(401, 'invalid_credentials'))).toBe(false);
    expect(endsSession(http(403, 'forbidden'))).toBe(false);
    expect(endsSession({ kind: 'network' })).toBe(false);
  });
});

describe('isProblem', () => {
  const http = (status: number, code: Extract<ApiError, { kind: 'http' }>['code']): ApiError => ({
    kind: 'http',
    status,
    code,
    title: null,
    detail: null,
    fieldErrors: [],
    retryAfterSeconds: null,
  });

  it('tells Beacon’s own answers from the same status sent by a proxy', () => {
    expect(isProblem(http(404, 'not_found'), 'not_found')).toBe(true);
    expect(isProblem(http(404, null), 'not_found')).toBe(false);
    expect(isProblem(http(403, 'forbidden'), 'not_found')).toBe(false);
    expect(isProblem({ kind: 'network' }, 'not_found')).toBe(false);
  });
});
