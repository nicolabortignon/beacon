// Session state transitions, without React, storage or network. Pure, so it can be unit-tested in Node.
//
// Signed in means a token is stored for the connected server. The server confirms it with
// GET /auth/session after launch and on returning to the foreground; until then `user` is null.
// Only a 401 ends the session: if the server can't be reached, the person stays signed in.

import type { ApiErrorCode, Session, User } from '@beacon/core';

export interface ServerConnection {
  /** Normalised origin, e.g. https://beacon.example.com */
  readonly url: string;
  /** Server version from /api/health, known once checked in this session. */
  readonly version?: string;
}

/** Progress of confirming the session with the server. */
export type SessionCheck =
  /** A check should start: after launch, on returning to the foreground, or when asked for. */
  | 'due'
  | 'checking'
  | 'confirmed'
  /** The last check couldn't reach the server; the session is kept until the server rejects it. */
  | 'unreachable';

/**
 * Why the server ended the session, for a notice on the sign-in screen: `password_changed` when a
 * password change or reset (on another device) ended it, `expired` for anything else.
 */
export type SignedOutReason = 'expired' | 'password_changed';

export type AuthState =
  | {
      readonly status: 'signed-out';
      /** Why the previous session ended; null when the person signed out themselves. */
      readonly reason: SignedOutReason | null;
    }
  | {
      readonly status: 'signed-in';
      readonly token: string;
      /** Null until the server has confirmed the session in this launch. */
      readonly user: User | null;
      readonly session: Session | null;
      readonly check: SessionCheck;
      /** When the last check started or the person signed in (ms since the epoch), for throttling. */
      readonly checkedAt: number | null;
    };

export interface SessionState {
  /** False until stored data has been read. */
  readonly ready: boolean;
  readonly server: ServerConnection | null;
  readonly auth: AuthState;
}

export type SessionAction =
  | { readonly type: 'loaded'; readonly url: string | null; readonly token: string | null }
  | { readonly type: 'connected'; readonly server: ServerConnection }
  /** `server` is the server that issued the token; sign-ins for another server are ignored. */
  | { readonly type: 'signed-in'; readonly server: string; readonly token: string; readonly user: User; readonly at: number }
  | { readonly type: 'check-requested' }
  | { readonly type: 'foregrounded'; readonly at: number }
  | { readonly type: 'check-started'; readonly token: string; readonly at: number }
  | { readonly type: 'check-succeeded'; readonly token: string; readonly user: User; readonly session: Session }
  | { readonly type: 'check-unreachable'; readonly token: string }
  /** The server rejected `token` (401). Ignored if the session has moved on to another token. */
  | { readonly type: 'unauthorized'; readonly token: string; readonly reason: SignedOutReason }
  /**
   * The server gave the session a new token (a password change), and `previous` no longer works.
   * Ignored if the session has moved on from `previous`.
   */
  | { readonly type: 'token-replaced'; readonly previous: string; readonly token: string }
  | { readonly type: 'signed-out' }
  | { readonly type: 'user-updated'; readonly user: User };

/** Returning to the foreground checks the session at most this often. */
export const FOREGROUND_CHECK_INTERVAL_MS = 30_000;

const SIGNED_OUT: AuthState = { status: 'signed-out', reason: null };

export const initialSessionState: SessionState = { ready: false, server: null, auth: SIGNED_OUT };

export function sessionReducer(state: SessionState, action: SessionAction): SessionState {
  switch (action.type) {
    case 'loaded': {
      if (state.ready) return state;
      // A server connected while storage was being read wins over the stored one.
      const server = state.server ?? (action.url === null ? null : { url: action.url });
      // The stored token belongs to the stored server, so it's only used if that's still the server.
      const { token } = action;
      const auth: AuthState =
        token !== null && server !== null && server.url === action.url && state.auth.status === 'signed-out'
          ? { status: 'signed-in', token, user: null, session: null, check: 'due', checkedAt: null }
          : state.auth;
      return { ...state, ready: true, server, auth };
    }
    case 'connected': {
      // Another server means another account, so sign out; reconnecting to the same one keeps the session.
      const sameServer = state.server?.url === action.server.url;
      return { ...state, server: action.server, auth: sameServer ? state.auth : SIGNED_OUT };
    }
    case 'signed-in':
      if (state.server?.url !== action.server) return state;
      return {
        ...state,
        auth: { status: 'signed-in', token: action.token, user: action.user, session: null, check: 'confirmed', checkedAt: action.at },
      };
    case 'check-requested':
      return requestCheck(state);
    case 'foregrounded': {
      const { auth } = state;
      if (auth.status !== 'signed-in') return state;
      if (auth.checkedAt !== null && action.at - auth.checkedAt < FOREGROUND_CHECK_INTERVAL_MS) return state;
      return requestCheck(state);
    }
    case 'check-started':
      return withSignedIn(state, action.token, (auth) => ({ ...auth, check: 'checking', checkedAt: action.at }));
    case 'check-succeeded':
      return withSignedIn(state, action.token, (auth) => ({ ...auth, user: action.user, session: action.session, check: 'confirmed' }));
    case 'check-unreachable':
      return withSignedIn(state, action.token, (auth) => ({ ...auth, check: 'unreachable' }));
    case 'unauthorized':
      return state.auth.status === 'signed-in' && state.auth.token === action.token
        ? { ...state, auth: { status: 'signed-out', reason: action.reason } }
        : state;
    case 'token-replaced':
      // The same session goes on: the person, the session and its check stay. A check still running
      // with the old token would have its answer ignored, so another one is due, with the new token.
      return withSignedIn(state, action.previous, (auth) => ({
        ...auth,
        token: action.token,
        check: auth.check === 'checking' ? 'due' : auth.check,
      }));
    case 'signed-out':
      return { ...state, auth: SIGNED_OUT };
    case 'user-updated': {
      const { auth } = state;
      if (auth.status !== 'signed-in' || (auth.user !== null && auth.user.id !== action.user.id)) return state;
      return { ...state, auth: { ...auth, user: action.user } };
    }
  }
}

type SignedInState = Extract<AuthState, { status: 'signed-in' }>;

/** Applies `update` only while signed in with `token`, so answers about an older token are ignored. */
function withSignedIn(state: SessionState, token: string, update: (auth: SignedInState) => SignedInState): SessionState {
  return state.auth.status === 'signed-in' && state.auth.token === token ? { ...state, auth: update(state.auth) } : state;
}

function requestCheck(state: SessionState): SessionState {
  const { auth } = state;
  // A check already due or running answers the request.
  if (auth.status !== 'signed-in' || auth.check === 'due' || auth.check === 'checking') return state;
  return { ...state, auth: { ...auth, check: 'due' } };
}

/** Why a rejected token's session ended, from the code of the 401 that rejected it. */
export function signedOutReasonFor(code: ApiErrorCode | null): SignedOutReason {
  return code === 'password_changed' ? 'password_changed' : 'expired';
}

export function isSignedIn(state: SessionState): boolean {
  return state.auth.status === 'signed-in';
}
