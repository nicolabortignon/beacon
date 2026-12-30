import type { User } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import { getUser, listUsers, login, revokeOtherSessions, revokeSession, updateProfile } from './accountsApi';
import { createApiClient, type ApiFetch } from './api';

const user: User = {
  id: '01890a5d-ac96-774b-bcce-b302099a8057',
  email: 'ada@example.com',
  displayName: 'Ada Lovelace',
  jobTitle: 'Engineer',
  department: 'Research',
  location: null,
  pronouns: null,
  bio: null,
  timeZone: 'Europe/London',
  orgRole: 'member',
  status: 'active',
  createdAt: '2026-12-30T10:00:00Z',
};

function clientAnswering(status: number, body?: unknown) {
  const fetch = vi.fn<ApiFetch>(async () => ({
    status,
    headers: { get: () => null },
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  }));
  return { fetch, api: createApiClient({ baseUrl: 'https://beacon.example.com', token: 'tok', fetch }) };
}

describe('login', () => {
  it('signs in as the mobile client with a trimmed email and returns the token', async () => {
    const { fetch, api } = clientAnswering(200, { user, token: 'new-token' });
    const result = await login(api, { email: '  ada@example.com ', password: ' secret with spaces ' });
    expect(result).toEqual({ ok: true, data: { user, token: 'new-token' } });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://beacon.example.com/api/v1/auth/login');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body!)).toEqual({ email: 'ada@example.com', password: ' secret with spaces ', client: 'mobile' });
  });

  it('rejects a success answer without a token, as a web-style answer would be', async () => {
    const { api } = clientAnswering(200, { user });
    expect(await login(api, { email: 'ada@example.com', password: 'x' })).toEqual({
      ok: false,
      error: { kind: 'invalid-response', status: 200 },
    });
  });
});

describe('listUsers', () => {
  it('asks for a page of the directory with the search text and cursor', async () => {
    const { fetch, api } = clientAnswering(200, { items: [], nextCursor: null });
    await listUsers(api, { q: ' design ', cursor: 'c2' });
    expect(fetch.mock.calls[0]![0]).toBe('https://beacon.example.com/api/v1/users?q=design&cursor=c2&limit=25');
  });

  it('leaves out an empty search', async () => {
    const { fetch, api } = clientAnswering(200, { items: [], nextCursor: null });
    await listUsers(api, { q: '   ' });
    expect(fetch.mock.calls[0]![0]).toBe('https://beacon.example.com/api/v1/users?limit=25');
  });

  it('rejects a page without items', async () => {
    const { api } = clientAnswering(200, { nextCursor: null });
    expect(await listUsers(api, {})).toMatchObject({ ok: false, error: { kind: 'invalid-response' } });
  });
});

describe('profile and session calls', () => {
  it('encodes IDs into paths', async () => {
    const { fetch, api } = clientAnswering(200, { ...user, manager: null, reports: [] });
    await getUser(api, 'a/b');
    expect(fetch.mock.calls[0]![0]).toBe('https://beacon.example.com/api/v1/users/a%2Fb');

    const revoke = clientAnswering(204);
    expect(await revokeSession(revoke.api, 's1')).toEqual({ ok: true, data: undefined });
    expect(revoke.fetch.mock.calls[0]![0]).toBe('https://beacon.example.com/api/v1/me/sessions/s1');
    expect(revoke.fetch.mock.calls[0]![1].method).toBe('DELETE');
  });

  it('sends a profile update as a PATCH and returns the updated user', async () => {
    const { fetch, api } = clientAnswering(200, { ...user, displayName: 'Ada King' });
    const result = await updateProfile(api, { displayName: 'Ada King', location: null });
    expect(result).toMatchObject({ ok: true, data: { displayName: 'Ada King' } });
    expect(fetch.mock.calls[0]![1]).toMatchObject({ method: 'PATCH', body: '{"displayName":"Ada King","location":null}' });
  });

  it('returns how many other sessions were revoked', async () => {
    const { api } = clientAnswering(200, { revoked: 2 });
    expect(await revokeOtherSessions(api)).toEqual({ ok: true, data: { revoked: 2 } });
  });
});
