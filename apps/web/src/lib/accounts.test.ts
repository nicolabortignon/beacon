import {CLIENT_HEADER} from '@beacon/core';
import {describe, expect, it, vi} from 'vitest';
import {json, noContent, problem} from '../test/mockApi';
import {accountsApi} from './accounts';
import {ApiProblemError} from './http';

/** Answers every request with `response`, and keeps the requests. */
function answerWith(response: () => Response) {
  const requests: Request[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(input instanceof Request ? input : new Request(input, init));
      return response();
    })
  );
  return requests;
}

describe('accountsApi', () => {
  it('reads without naming the client, and writes naming it, as the CSRF guard asks', async () => {
    const requests = answerWith(() => json({needsSetup: false, orgName: 'Northwind'}));
    await accountsApi.setupStatus();
    await accountsApi.login({email: 'ada@northwind.example', password: 'secret', client: 'web'});

    const [read, write] = requests;
    expect(read?.method).toBe('GET');
    expect(new URL(read?.url ?? '').pathname).toBe('/api/v1/setup');
    expect(read?.headers.has(CLIENT_HEADER)).toBe(false);
    expect(write?.method).toBe('POST');
    expect(new URL(write?.url ?? '').pathname).toBe('/api/v1/auth/login');
    expect(write?.headers.get(CLIENT_HEADER)).toBe('web');
    expect(write?.headers.get('Content-Type')).toBe('application/json');
    expect(await write?.json()).toEqual({
      email: 'ada@northwind.example',
      password: 'secret',
      client: 'web'
    });
  });

  it('puts identifiers in the path encoded, and leaves empty query values out', async () => {
    const requests = answerWith(() => json({items: [], nextCursor: null}));
    await accountsApi.profile('a/b c');
    await accountsApi.directory({q: 'ada', cursor: null, limit: 10});

    expect(new URL(requests[0]?.url ?? '').pathname).toBe('/api/v1/users/a%2Fb%20c');
    const directory = new URL(requests[1]?.url ?? '');
    expect(directory.pathname).toBe('/api/v1/users');
    expect([...directory.searchParams]).toEqual([
      ['q', 'ada'],
      ['limit', '10']
    ]);
  });

  it('resolves with nothing for 204 No Content', async () => {
    answerWith(() => noContent());
    await expect(accountsApi.revokeSession('s1')).resolves.toBeUndefined();
  });

  it('rejects with the problem the server sent, and how long to wait when asked', async () => {
    answerWith(() =>
      problem(
        429,
        'rate_limited',
        {errors: [{field: 'email', message: 'Too many attempts.'}]},
        {'Retry-After': '30'}
      )
    );

    const error = await accountsApi
      .login({email: 'ada@northwind.example', password: 'x', client: 'web'})
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiProblemError);
    const problemError = error as ApiProblemError;
    expect(problemError.status).toBe(429);
    expect(problemError.code).toBe('rate_limited');
    expect(problemError.fieldErrors).toEqual({email: 'Too many attempts.'});
    expect(problemError.retryAfterSeconds).toBe(30);
  });

  it('changes the password and uses reset links at their own addresses (Hadar)', async () => {
    const requests = answerWith(() => json({sessionsEnded: 2}));
    await accountsApi.changePassword({currentPassword: 'old one', newPassword: 'new one'});
    await accountsApi.passwordResetPreview('t/k');
    await accountsApi.completePasswordReset('t/k', {newPassword: 'new one', client: 'web'});

    const [change, preview, complete] = requests;
    expect(change?.method).toBe('POST');
    expect(new URL(change?.url ?? '').pathname).toBe('/api/v1/me/password');
    expect(change?.headers.get(CLIENT_HEADER)).toBe('web');
    expect(await change?.json()).toEqual({currentPassword: 'old one', newPassword: 'new one'});
    expect(preview?.method).toBe('GET');
    expect(new URL(preview?.url ?? '').pathname).toBe('/api/v1/password-resets/t%2Fk/preview');
    expect(complete?.method).toBe('POST');
    expect(new URL(complete?.url ?? '').pathname).toBe('/api/v1/password-resets/t%2Fk/complete');
    expect(await complete?.json()).toEqual({newPassword: 'new one', client: 'web'});
  });

  it('passes on a failure to reach the server', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );
    await expect(accountsApi.session()).rejects.toThrow(TypeError);
  });
});
