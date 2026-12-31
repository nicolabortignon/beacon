import {ApiError} from '@beacon/api';
import {describe, expect, it, vi} from 'vitest';
import {ApiProblemError, apiFetch, isUnauthorized, parseRetryAfter, problemOf} from './http';

function stubFetch(response: () => Response) {
  const fetch = vi.fn(async (_request: Request) => response());
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

/** The ApiProblemError that `promise` rejects with. */
async function rejection(promise: Promise<unknown>): Promise<ApiProblemError> {
  const error: unknown = await promise.then(
    () => undefined,
    (reason: unknown) => reason
  );
  if (!(error instanceof ApiProblemError)) {
    throw new Error(`Expected an ApiProblemError, got ${String(error)}`);
  }
  return error;
}

function problem(status: number, body: object, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify({type: 'about:blank', title: 'Error', status, ...body}), {
    status,
    headers: {'Content-Type': 'application/problem+json', ...headers}
  });
}

describe('apiFetch', () => {
  it('requests /api/v1 on this origin with the session cookie and parses the JSON answer', async () => {
    const fetch = stubFetch(() => Response.json({needsSetup: false, orgName: 'Northwind'}));

    const body = await apiFetch('/setup');

    expect(body).toEqual({needsSetup: false, orgName: 'Northwind'});
    const request = fetch.mock.calls[0]![0];
    expect(request.method).toBe('GET');
    expect(request.url).toBe(`${window.location.origin}/api/v1/setup`);
    expect(request.credentials).toBe('same-origin');
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'] as const)(
    'sends X-Beacon-Client: web on %s, which the server requires as CSRF protection',
    async method => {
      const fetch = stubFetch(() => new Response(null, {status: 204}));

      await apiFetch('/me/sessions/42', {method});

      expect(fetch.mock.calls[0]![0].headers.get('X-Beacon-Client')).toBe('web');
    }
  );

  it('leaves the client header off safe requests', async () => {
    const fetch = stubFetch(() => Response.json({items: []}));

    await apiFetch('/me/sessions');

    expect(fetch.mock.calls[0]![0].headers.has('X-Beacon-Client')).toBe(false);
  });

  it('sends bodies as JSON', async () => {
    const fetch = stubFetch(() => Response.json({user: {}}));

    await apiFetch('/auth/login', {method: 'POST', body: {email: 'a@example.com', password: 'x'}});

    const request = fetch.mock.calls[0]![0];
    expect(request.headers.get('Content-Type')).toBe('application/json');
    expect(await request.json()).toEqual({email: 'a@example.com', password: 'x'});
  });

  it('sends extra headers, without letting them replace the client header', async () => {
    const fetch = stubFetch(() => Response.json({}, {status: 201}));

    await apiFetch('/groups/42/posts', {
      method: 'POST',
      body: {body: 'Hello'},
      headers: {'Idempotency-Key': 'key-1', 'X-Beacon-Client': 'mobile'}
    });

    const request = fetch.mock.calls[0]![0];
    expect(request.headers.get('Idempotency-Key')).toBe('key-1');
    expect(request.headers.get('X-Beacon-Client')).toBe('web');
  });

  it('adds non-empty query parameters', async () => {
    const fetch = stubFetch(() => Response.json({items: [], nextCursor: null}));

    await apiFetch('/users', {query: {q: 'ada lovelace', cursor: undefined, limit: 25, x: ''}});

    expect(fetch.mock.calls[0]![0].url).toBe(
      `${window.location.origin}/api/v1/users?q=ada+lovelace&limit=25`
    );
  });

  it('resolves with undefined for 204 No Content', async () => {
    stubFetch(() => new Response(null, {status: 204}));

    await expect(apiFetch('/auth/logout', {method: 'POST'})).resolves.toBeUndefined();
  });

  it('rejects with the problem details and code the server sent', async () => {
    stubFetch(() =>
      problem(422, {
        code: 'validation_failed',
        errors: [
          {field: 'displayName', message: 'Enter your name.'},
          {field: 'displayName', message: 'A second message for the same field.'},
          {field: 'bio', message: 'Keep it under 500 characters.'}
        ]
      })
    );

    const error = await rejection(apiFetch('/users/me', {method: 'PATCH', body: {}}));

    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(422);
    expect(error.code).toBe('validation_failed');
    expect(error.fieldErrors).toEqual({
      displayName: 'Enter your name.',
      bio: 'Keep it under 500 characters.'
    });
    expect(problemOf(error)).toBe(error);
  });

  it('picks out the field errors for the fields a form has', async () => {
    stubFetch(() =>
      problem(422, {
        code: 'validation_failed',
        errors: [
          {field: 'displayName', message: 'Enter your name.'},
          {field: 'client', message: 'Unknown client.'}
        ]
      })
    );

    const error = await rejection(apiFetch('/users/me', {method: 'PATCH', body: {}}));

    expect(error.fieldErrorsIn(['displayName', 'password'])).toEqual({
      displayName: 'Enter your name.'
    });
    expect(error.fieldErrorsIn(['password'])).toEqual({});
  });

  it('reads Retry-After on 429 responses', async () => {
    stubFetch(() => problem(429, {code: 'rate_limited'}, {'Retry-After': '42'}));

    const error = await rejection(apiFetch('/auth/login', {method: 'POST', body: {}}));

    expect(error.code).toBe('rate_limited');
    expect(error.retryAfterSeconds).toBe(42);
  });

  it('rejects with an ApiProblemError without details when the error body is not JSON', async () => {
    stubFetch(() => new Response('Bad gateway', {status: 502}));

    const error = await rejection(apiFetch('/users'));

    expect(error.status).toBe(502);
    expect(error.problem).toBeUndefined();
    expect(error.code).toBeUndefined();
  });

  it('passes network failures through', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );

    await expect(apiFetch('/users')).rejects.toThrow('Failed to fetch');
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
