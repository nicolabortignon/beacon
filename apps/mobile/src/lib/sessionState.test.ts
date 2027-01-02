import type { Session, User } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import {
  FOREGROUND_CHECK_INTERVAL_MS,
  initialSessionState,
  isSignedIn,
  sessionReducer,
  type SessionAction,
  type SessionState,
} from './sessionState';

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

const session: Session = {
  id: 's1',
  client: 'mobile',
  userAgent: 'Beacon/0.0.2 (iOS 18.2; iPhone)',
  ip: '192.168.1.20',
  createdAt: '2026-12-30T10:00:00Z',
  lastSeenAt: '2026-12-30T10:00:00Z',
  expiresAt: '2027-03-30T10:00:00Z',
  current: true,
};

const run = (actions: SessionAction[], from: SessionState = initialSessionState) => actions.reduce(sessionReducer, from);

/** Launched with a stored token for server A, before the server has confirmed it. */
const launchedWithToken = () => run([{ type: 'loaded', url: A, token: 'tok' }]);

/** Signed in on server A, with the last check (or the sign-in) at t=1000. */
const signedIn = () => run([{ type: 'loaded', url: A, token: null }, { type: 'signed-in', server: A, token: 'tok', user, at: 1000 }]);

describe('loading stored data', () => {
  it('becomes ready, signed out, when there is no token', () => {
    expect(run([{ type: 'loaded', url: A, token: null }])).toEqual({ ready: true, server: { url: A }, auth: { status: 'signed-out', reason: null } });
    expect(run([{ type: 'loaded', url: null, token: null }])).toEqual({ ready: true, server: null, auth: { status: 'signed-out', reason: null } });
  });

  it('signs in with a stored token straight away, with a session check due', () => {
    const state = launchedWithToken();
    expect(isSignedIn(state)).toBe(true);
    expect(state.auth).toEqual({ status: 'signed-in', token: 'tok', user: null, session: null, check: 'due', checkedAt: null });
  });

  it('does not let a late storage read replace a server connected meanwhile, or use its token', () => {
    const state = run([
      { type: 'connected', server: { url: B } },
      { type: 'loaded', url: A, token: 'token-for-a' },
    ]);
    expect(state.server).toEqual({ url: B });
    expect(isSignedIn(state)).toBe(false);
  });
});

describe('connecting to a server', () => {
  it('signs out when connecting to a different server', () => {
    const next = sessionReducer(signedIn(), { type: 'connected', server: { url: B, version: '0.0.2' } });
    expect(next.server).toEqual({ url: B, version: '0.0.2' });
    expect(next.auth).toEqual({ status: 'signed-out', reason: null });
  });

  it('keeps the session when reconnecting to the same server', () => {
    const next = sessionReducer(signedIn(), { type: 'connected', server: { url: A, version: '0.0.2' } });
    expect(next.server).toEqual({ url: A, version: '0.0.2' });
    expect(isSignedIn(next)).toBe(true);
  });
});

describe('signing in and out', () => {
  it('signs in with the user from the sign-in answer, already confirmed', () => {
    expect(signedIn().auth).toEqual({ status: 'signed-in', token: 'tok', user, session: null, check: 'confirmed', checkedAt: 1000 });
  });

  it('ignores a sign-in that finished after the person switched to another server', () => {
    const state = run([{ type: 'loaded', url: B, token: null }, { type: 'signed-in', server: A, token: 'tok-from-a', user, at: 1 }]);
    expect(isSignedIn(state)).toBe(false);
  });

  it('signs out without a notice when the person signs out', () => {
    expect(sessionReducer(signedIn(), { type: 'signed-out' }).auth).toEqual({ status: 'signed-out', reason: null });
  });
});

describe('checking the session', () => {
  it('records the user and session when the server confirms the token', () => {
    const state = run(
      [
        { type: 'check-started', token: 'tok', at: 5000 },
        { type: 'check-succeeded', token: 'tok', user, session },
      ],
      launchedWithToken(),
    );
    expect(state.auth).toEqual({ status: 'signed-in', token: 'tok', user, session, check: 'confirmed', checkedAt: 5000 });
  });

  it('stays signed in when the server cannot be reached', () => {
    const state = run(
      [
        { type: 'check-started', token: 'tok', at: 5000 },
        { type: 'check-unreachable', token: 'tok' },
      ],
      launchedWithToken(),
    );
    expect(state.auth).toMatchObject({ status: 'signed-in', check: 'unreachable' });
  });

  it('signs out with an "expired" notice when the server rejects the token, keeping the server', () => {
    const state = sessionReducer(launchedWithToken(), { type: 'unauthorized', token: 'tok' });
    expect(state.auth).toEqual({ status: 'signed-out', reason: 'expired' });
    expect(state.server).toEqual({ url: A });
  });

  it('ignores answers about an older token', () => {
    const newer = run([{ type: 'signed-out' }, { type: 'signed-in', server: A, token: 'new', user, at: 1 }], launchedWithToken());
    expect(sessionReducer(newer, { type: 'unauthorized', token: 'tok' })).toBe(newer);
    expect(sessionReducer(newer, { type: 'check-unreachable', token: 'tok' })).toBe(newer);
  });

  it('asks for a check on request, unless one is already due or running', () => {
    const requested = sessionReducer(signedIn(), { type: 'check-requested' });
    expect(requested.auth).toMatchObject({ check: 'due' });
    const running = sessionReducer(requested, { type: 'check-started', token: 'tok', at: 2000 });
    expect(sessionReducer(running, { type: 'check-requested' })).toBe(running);
    expect(sessionReducer(initialSessionState, { type: 'check-requested' })).toBe(initialSessionState);
  });

  it('checks on returning to the foreground at most every 30 seconds', () => {
    const soon = sessionReducer(signedIn(), { type: 'foregrounded', at: 1000 + FOREGROUND_CHECK_INTERVAL_MS - 1 });
    expect(soon.auth).toMatchObject({ check: 'confirmed' });
    const later = sessionReducer(signedIn(), { type: 'foregrounded', at: 1000 + FOREGROUND_CHECK_INTERVAL_MS });
    expect(later.auth).toMatchObject({ check: 'due' });
  });

  it('retries on returning to the foreground after the server could not be reached', () => {
    const offline = run([{ type: 'check-started', token: 'tok', at: 0 }, { type: 'check-unreachable', token: 'tok' }], launchedWithToken());
    expect(sessionReducer(offline, { type: 'foregrounded', at: FOREGROUND_CHECK_INTERVAL_MS }).auth).toMatchObject({ check: 'due' });
  });
});

describe('profile changes', () => {
  it('replaces the signed-in user after an edit', () => {
    const renamed = { ...user, displayName: 'Ada King' };
    expect(sessionReducer(signedIn(), { type: 'user-updated', user: renamed }).auth).toMatchObject({ user: renamed });
  });

  it('ignores an update for someone else', () => {
    const state = signedIn();
    expect(sessionReducer(state, { type: 'user-updated', user: { ...user, id: 'u2' } })).toBe(state);
  });
});
