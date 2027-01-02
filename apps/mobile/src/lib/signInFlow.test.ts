import type { User } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import type { SignedIn } from './accountsApi';
import type { ApiResult } from './api';
import { signInToServer, type SignInDependencies } from './signInFlow';

const A = 'https://a.example.com';
const B = 'https://b.example.com';

const user: User = {
  id: 'u1',
  email: 'ada@example.com',
  displayName: 'Ada Lovelace',
  jobTitle: null,
  department: null,
  location: null,
  pronouns: null,
  bio: null,
  timeZone: null,
  orgRole: 'member',
  status: 'active',
  createdAt: '2026-12-30T10:00:00Z',
  photo: null,
};

const credentials = { email: 'ada@example.com', password: 'correct horse' };

function deps(overrides: Partial<SignInDependencies> = {}) {
  return {
    login: vi.fn(async (): Promise<ApiResult<SignedIn>> => ({ ok: true, data: { user, token: 'new-token' } })),
    currentServer: vi.fn(() => A),
    saveToken: vi.fn(async () => {}),
    revoke: vi.fn(async () => {}),
    ...overrides,
  };
}

describe('signInToServer', () => {
  it('signs in and stores the token for that server', async () => {
    const d = deps();
    expect(await signInToServer(A, credentials, d)).toEqual({ ok: true, data: { user, token: 'new-token' } });
    expect(d.login).toHaveBeenCalledWith(A, credentials);
    expect(d.saveToken).toHaveBeenCalledWith(A, 'new-token');
    expect(d.revoke).not.toHaveBeenCalled();
  });

  it('ends the new session instead of storing it when the server changed meanwhile', async () => {
    const d = deps({ currentServer: vi.fn(() => B) });
    expect(await signInToServer(A, credentials, d)).toEqual({ ok: false, error: { kind: 'aborted' } });
    expect(d.saveToken).not.toHaveBeenCalled();
    expect(d.revoke).toHaveBeenCalledWith(A, 'new-token');
  });

  it('still reports the cancellation when ending the stray session fails', async () => {
    const d = deps({ currentServer: vi.fn(() => null), revoke: vi.fn(async () => Promise.reject(new Error('offline'))) });
    expect(await signInToServer(A, credentials, d)).toEqual({ ok: false, error: { kind: 'aborted' } });
  });

  it('passes sign-in failures through without storing anything', async () => {
    const d = deps({ login: vi.fn(async (): Promise<ApiResult<SignedIn>> => ({ ok: false, error: { kind: 'network' } })) });
    expect(await signInToServer(A, credentials, d)).toEqual({ ok: false, error: { kind: 'network' } });
    expect(d.saveToken).not.toHaveBeenCalled();
  });

  it('signs in for this launch when the Keychain refuses the token', async () => {
    const d = deps({ saveToken: vi.fn(async () => Promise.reject(new Error('keychain unavailable'))) });
    expect(await signInToServer(A, credentials, d)).toMatchObject({ ok: true });
  });
});
