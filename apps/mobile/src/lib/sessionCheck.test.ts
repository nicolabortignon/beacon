import { describe, expect, it } from 'vitest';
import { createApiClient, type ApiFetch } from './api';
import { actionForCheck, checkSession, isForegroundTransition } from './sessionCheck';

const user = {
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
const session = {
  id: 's1',
  client: 'mobile',
  userAgent: 'Beacon/0.0.2 (iOS 18.2; iPhone)',
  ip: null,
  createdAt: '2026-12-30T10:00:00Z',
  lastSeenAt: '2026-12-30T10:00:00Z',
  expiresAt: '2027-03-30T10:00:00Z',
  current: true,
};

function clientAnswering(answer: { status: number; body?: unknown } | 'offline') {
  const fetch: ApiFetch = async () => {
    if (answer === 'offline') throw new TypeError('Network request failed');
    return { status: answer.status, headers: { get: () => null }, text: async () => (answer.body === undefined ? '' : JSON.stringify(answer.body)) };
  };
  return createApiClient({ baseUrl: 'https://beacon.example.com', token: 'tok', fetch });
}

describe('checkSession', () => {
  it('confirms the session with the user and session from the server', async () => {
    expect(await checkSession(clientAnswering({ status: 200, body: { user, session } }))).toEqual({ kind: 'confirmed', user, session });
  });

  it('reports a rejected token on 401, with why', async () => {
    expect(await checkSession(clientAnswering({ status: 401, body: { code: 'unauthorized' } }))).toEqual({ kind: 'rejected', reason: 'expired' });
    expect(await checkSession(clientAnswering({ status: 401 }))).toEqual({ kind: 'rejected', reason: 'expired' });
    expect(await checkSession(clientAnswering({ status: 401, body: { code: 'password_changed' } }))).toEqual({
      kind: 'rejected',
      reason: 'password_changed',
    });
  });

  it('keeps the session when nothing is known: offline, server errors, odd answers', async () => {
    expect(await checkSession(clientAnswering('offline'))).toEqual({ kind: 'unreachable' });
    expect(await checkSession(clientAnswering({ status: 503 }))).toEqual({ kind: 'unreachable' });
    expect(await checkSession(clientAnswering({ status: 200, body: { user } }))).toEqual({ kind: 'unreachable' });
  });
});

describe('actionForCheck', () => {
  it('turns each outcome into the state change for that token', () => {
    const confirmed = { kind: 'confirmed', user, session } as unknown as Parameters<typeof actionForCheck>[1];
    expect(actionForCheck('tok', confirmed)).toEqual({ type: 'check-succeeded', token: 'tok', user, session });
    expect(actionForCheck('tok', { kind: 'rejected', reason: 'expired' })).toEqual({ type: 'unauthorized', token: 'tok', reason: 'expired' });
    expect(actionForCheck('tok', { kind: 'rejected', reason: 'password_changed' })).toEqual({
      type: 'unauthorized',
      token: 'tok',
      reason: 'password_changed',
    });
    expect(actionForCheck('tok', { kind: 'unreachable' })).toEqual({ type: 'check-unreachable', token: 'tok' });
  });
});

describe('isForegroundTransition', () => {
  it('is true when the app becomes active again', () => {
    expect(isForegroundTransition('background', 'active')).toBe(true);
    expect(isForegroundTransition('inactive', 'active')).toBe(true);
  });

  it('is false for other changes', () => {
    expect(isForegroundTransition('active', 'active')).toBe(false);
    expect(isForegroundTransition('active', 'background')).toBe(false);
    expect(isForegroundTransition('active', 'inactive')).toBe(false);
  });
});
