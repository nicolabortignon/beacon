import type { User } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import {
  changePassword,
  getDirectoryFacets,
  getPreferences,
  getSession,
  getUser,
  listSessions,
  listUsers,
  login,
  parsePersonPhoto,
  removeMyPhoto,
  revokeOtherSessions,
  revokeSession,
  setMyPhoto,
  updatePreferences,
  updateProfile,
} from './accountsApi';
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
  photo: null,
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

describe('changePassword', () => {
  it('sends both passwords as typed, and returns how many devices were signed out with the new token', async () => {
    const { fetch, api } = clientAnswering(200, { sessionsEnded: 2, token: 'rotated' });
    const result = await changePassword(api, { currentPassword: ' old secret ', newPassword: ' a new long secret ' });
    expect(result).toEqual({ ok: true, data: { sessionsEnded: 2, token: 'rotated' } });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://beacon.example.com/api/v1/me/password');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer tok');
    expect(JSON.parse(init.body!)).toEqual({ currentPassword: ' old secret ', newPassword: ' a new long secret ' });
  });

  it('rejects a success answer without a token, as a web-style answer would be', async () => {
    const { api } = clientAnswering(200, { sessionsEnded: 0 });
    expect(await changePassword(api, { currentPassword: 'a', newPassword: 'b' })).toEqual({
      ok: false,
      error: { kind: 'invalid-response', status: 200 },
    });
    const { api: empty } = clientAnswering(200, { sessionsEnded: 0, token: '' });
    expect(await changePassword(empty, { currentPassword: 'a', newPassword: 'b' })).toMatchObject({ ok: false, error: { kind: 'invalid-response' } });
  });

  it('keeps the new token when the count is malformed, reading it as none: the old token no longer works', async () => {
    for (const sessionsEnded of [undefined, '2', -1, 1.5]) {
      const { api } = clientAnswering(200, { sessionsEnded, token: 'rotated' });
      expect(await changePassword(api, { currentPassword: 'a', newPassword: 'b' })).toEqual({ ok: true, data: { sessionsEnded: 0, token: 'rotated' } });
    }
  });

  it('passes refusals through with their field errors', async () => {
    const { api } = clientAnswering(422, {
      code: 'validation_failed',
      status: 422,
      errors: [{ field: 'currentPassword', message: 'Your current password is incorrect.' }],
    });
    expect(await changePassword(api, { currentPassword: 'wrong', newPassword: 'b' })).toMatchObject({
      ok: false,
      error: { kind: 'http', status: 422, code: 'validation_failed', fieldErrors: [{ field: 'currentPassword', message: 'Your current password is incorrect.' }] },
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

  it('sends the department and location filters, trimmed, with the search and cursor', async () => {
    const { fetch, api } = clientAnswering(200, { items: [], nextCursor: null });
    await listUsers(api, { q: 'ada', department: ' Engines ', location: 'São Paulo', cursor: 'c2' });
    expect(fetch.mock.calls[0]![0]).toBe(
      'https://beacon.example.com/api/v1/users?q=ada&department=Engines&location=S%C3%A3o%20Paulo&cursor=c2&limit=25',
    );
  });

  it('leaves out filters that are empty, or that the server would refuse', async () => {
    const { fetch, api } = clientAnswering(200, { items: [], nextCursor: null });
    await listUsers(api, { department: '  ', location: 'x'.repeat(101) });
    await listUsers(api, { department: 'Eng\u0007ines', location: undefined });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://beacon.example.com/api/v1/users?limit=25',
      'https://beacon.example.com/api/v1/users?limit=25',
    ]);
  });
});

describe('getDirectoryFacets', () => {
  const facets = {
    departments: [
      { value: 'Engines', count: 42 },
      { value: 'Research', count: 1 },
    ],
    locations: [{ value: 'London', count: 3000 }],
  };

  it('asks for the choices narrowed by the other filter, and returns them', async () => {
    const { fetch, api } = clientAnswering(200, facets);
    expect(await getDirectoryFacets(api, { department: ' Engines ', location: '' })).toEqual({ ok: true, data: facets });
    expect(fetch.mock.calls[0]![0]).toBe('https://beacon.example.com/api/v1/users/facets?department=Engines');
  });

  it('asks for every choice without filters', async () => {
    const { fetch, api } = clientAnswering(200, facets);
    await getDirectoryFacets(api, {});
    expect(fetch.mock.calls[0]![0]).toBe('https://beacon.example.com/api/v1/users/facets');
  });

  it('drops malformed choices, and reads a missing or malformed list as empty', async () => {
    const { api } = clientAnswering(200, {
      departments: [
        { value: 'Engines', count: 42 },
        { value: '', count: 3 },
        { value: '   ', count: 3 },
        { value: 'Research', count: -1 },
        { value: 'Design', count: 1.5 },
        { value: 7, count: 2 },
        { value: 'Sales' },
        null,
        'Finance',
        { value: ' Marketing ', count: 0 },
        { value: 'engines', count: 2 },
      ],
      locations: 'London',
    });
    expect(await getDirectoryFacets(api, {})).toEqual({
      ok: true,
      data: {
        departments: [
          { value: 'Engines', count: 42 },
          { value: 'Marketing', count: 0 },
        ],
        locations: [],
      },
    });
  });

  it('rejects an answer that is not an object', async () => {
    const { api } = clientAnswering(200, [{ value: 'Engines', count: 1 }]);
    expect(await getDirectoryFacets(api, {})).toEqual({ ok: false, error: { kind: 'invalid-response', status: 200 } });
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

describe('profile photo', () => {
  const media = '0190a3c4-5e6f-7a8b-9c0d-1e2f3a4b5c6d';
  const photo = { thumb: `/api/v1/media/${media}/thumb`, large: `/api/v1/media/${media}/large` };

  it('makes one of the person’s uploads their photo, and answers with them as they are now', async () => {
    const { fetch, api } = clientAnswering(200, { ...user, photo });
    expect(await setMyPhoto(api, 'upload-1')).toEqual({ ok: true, data: { ...user, photo } });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://beacon.example.com/api/v1/users/me/photo');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body!)).toEqual({ uploadId: 'upload-1' });
  });

  it('keeps the server’s words when it refuses the upload', async () => {
    const { api } = clientAnswering(422, { code: 'validation_failed', errors: [{ field: 'uploadId', message: 'Choose a photo at least 128 pixels wide and tall.' }] });
    expect(await setMyPhoto(api, 'upload-1')).toMatchObject({
      ok: false,
      error: { status: 422, code: 'validation_failed', fieldErrors: [{ field: 'uploadId', message: 'Choose a photo at least 128 pixels wide and tall.' }] },
    });
  });

  it('removes the person’s photo, and answers with them without one', async () => {
    const { fetch, api } = clientAnswering(200, user);
    expect(await removeMyPhoto(api)).toEqual({ ok: true, data: user });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://beacon.example.com/api/v1/users/me/photo');
    expect(init.method).toBe('DELETE');
  });
});

describe('preferences', () => {
  it('reads the signed-in person’s preferences', async () => {
    const { fetch, api } = clientAnswering(200, { theme: 'dark', sharePresence: false, shareReadReceipts: true });
    expect(await getPreferences(api)).toEqual({
      ok: true,
      data: { theme: 'dark', sharePresence: false, shareReadReceipts: true },
    });
    expect(fetch.mock.calls[0]![0]).toBe('https://beacon.example.com/api/v1/me/preferences');
    expect(fetch.mock.calls[0]![1].method).toBe('GET');
  });

  it('saves a change as a PATCH with only what changed, and returns the preferences as saved', async () => {
    const { fetch, api } = clientAnswering(200, { theme: 'light', sharePresence: true, shareReadReceipts: false });
    expect(await updatePreferences(api, { theme: 'light' })).toEqual({
      ok: true,
      data: { theme: 'light', sharePresence: true, shareReadReceipts: false },
    });
    expect(fetch.mock.calls[0]![0]).toBe('https://beacon.example.com/api/v1/me/preferences');
    expect(fetch.mock.calls[0]![1]).toMatchObject({ method: 'PATCH', body: '{"theme":"light"}' });
  });

  it('reports a theme the server refused as a failure', async () => {
    const { api } = clientAnswering(422, {
      type: 'about:blank',
      title: 'Validation failed',
      status: 422,
      code: 'validation_failed',
      errors: [{ field: 'theme', message: 'unknown theme' }],
    });
    expect(await updatePreferences(api, { theme: 'light' })).toMatchObject({ ok: false, error: { kind: 'http', status: 422, code: 'validation_failed' } });
  });

  it('rejects preferences with a theme this app doesn’t know, or none', async () => {
    for (const body of [{ theme: 'sepia' }, { theme: 'Dark' }, {}, { theme: null }, ['dark'], 'dark']) {
      const { api } = clientAnswering(200, body);
      expect(await getPreferences(api)).toEqual({ ok: false, error: { kind: 'invalid-response', status: 200 } });
    }
  });

  it('keeps only the preferences the app knows, reading a switch an older server leaves out as on', async () => {
    const { api } = clientAnswering(200, { theme: 'system', density: 'compact' });
    expect(await getPreferences(api)).toEqual({
      ok: true,
      data: { theme: 'system', sharePresence: true, shareReadReceipts: true },
    });
  });
});

describe('answer parsing', () => {
  const { email: _email, location: _location, pronouns: _pronouns, bio: _bio, timeZone: _timeZone, ...withoutOptional } = user;

  it('treats omitted optional fields as null, so screens never see undefined', async () => {
    const { api } = clientAnswering(200, { ...withoutOptional, email: 'ada@example.com', jobTitle: undefined, reports: [] });
    const result = await getUser(api, user.id);
    expect(result).toMatchObject({ ok: true, data: { location: null, pronouns: null, bio: null, timeZone: null, jobTitle: null, manager: null } });
  });

  it('rejects a profile whose manager is not a person', async () => {
    const { api } = clientAnswering(200, { ...user, manager: 'Grace', reports: [] });
    expect(await getUser(api, user.id)).toEqual({ ok: false, error: { kind: 'invalid-response', status: 200 } });
  });

  it('rejects a profile with fields of the wrong type', async () => {
    const { api } = clientAnswering(200, { ...user, jobTitle: 42, manager: null, reports: [] });
    expect(await getUser(api, user.id)).toEqual({ ok: false, error: { kind: 'invalid-response', status: 200 } });
  });

  it('reads a profile photo as the server’s own media paths, and anything else as none', () => {
    const id = '0192f1e4-7c3a-7d2e-9b10-3f6e8a1c2d4b';
    const photo = { thumb: `/api/v1/media/${id}/thumb`, large: `/api/v1/media/${id}/large` };
    expect(parsePersonPhoto(photo)).toEqual(photo);
    for (const other of [
      null,
      undefined,
      'photo.jpg',
      { thumb: photo.thumb },
      { thumb: photo.large, large: photo.thumb },
      { thumb: `https://tracker.example/${id}/thumb`, large: photo.large },
      { thumb: `//tracker.example/api/v1/media/${id}/thumb`, large: photo.large },
      { thumb: `/api/v1/media/${id}/thumb?x=1`, large: photo.large },
      { thumb: `/api/v1/uploads/${id}/thumb`, large: photo.large },
    ]) {
      expect(parsePersonPhoto(other), JSON.stringify(other)).toBeNull();
    }
  });

  it('keeps a person whose photo is malformed, without the photo', async () => {
    const grace = { id: 'u2', displayName: 'Grace Hopper', jobTitle: null, department: null };
    const page = clientAnswering(200, { items: [{ ...grace, photo: { thumb: 'https://x.example/a.jpg' } }, grace], nextCursor: null });
    expect(await listUsers(page.api, {})).toEqual({
      ok: true,
      data: { items: [{ ...grace, photo: null }, { ...grace, photo: null }], nextCursor: null },
    });
  });

  it('drops malformed people from lists instead of failing the whole page', async () => {
    const grace = { id: 'u2', displayName: 'Grace Hopper', jobTitle: null, department: 'Navy', photo: null };
    const profile = clientAnswering(200, { ...user, manager: grace, reports: [grace, { id: 7 }, null] });
    expect(await getUser(profile.api, user.id)).toMatchObject({ ok: true, data: { manager: grace, reports: [grace] } });

    const page = clientAnswering(200, { items: [grace, { displayName: 'No id' }], nextCursor: undefined });
    expect(await listUsers(page.api, {})).toEqual({ ok: true, data: { items: [grace], nextCursor: null } });
  });

  describe('sessions', () => {
    const session = {
      id: 's1',
      client: 'mobile',
      userAgent: 'Beacon/0.0.2 (iOS 18.2; iPhone)',
      ip: '192.168.1.20',
      createdAt: '2026-12-30T10:00:00Z',
      lastSeenAt: '2026-12-30T10:00:00Z',
      expiresAt: '2027-03-30T10:00:00Z',
      current: true,
    };

    it('reads the user and session of a session answer', async () => {
      const { api } = clientAnswering(200, { user, session });
      expect(await getSession(api)).toEqual({ ok: true, data: { user, session } });
    });

    it('keeps a device with malformed details, reading them as unknown and the device as another one', async () => {
      const { api } = clientAnswering(200, { items: [session, { ...session, id: 's2', current: 'yes', ip: 42, userAgent: {} }] });
      expect(await listSessions(api)).toEqual({
        ok: true,
        data: { items: [session, { ...session, id: 's2', current: false, ip: null, userAgent: null }] },
      });
    });

    it('fails the whole list when a device has no ID, rather than hiding it', async () => {
      const { api } = clientAnswering(200, { items: [session, { ...session, id: 3 }] });
      expect(await listSessions(api)).toEqual({ ok: false, error: { kind: 'invalid-response', status: 200 } });
    });
  });
});
