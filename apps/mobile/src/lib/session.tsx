// The session for the whole app: the connected server, the stored token and the signed-in person.
// The rules live in pure modules (sessionState, sessionCheck, storedSession); this provider runs
// them against React, the Keychain and the network.

import type { User } from '@beacon/core';
import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { login, logout } from './accountsApi';
import { createApiClient, type ApiClient, type ApiResult } from './api';
import { USER_AGENT } from './deviceInfo';
import { installMarker } from './installMarker';
import { useMediaCaches } from './media/useMediaCaches';
import { secureStore } from './secureStore';
import { actionForCheck, checkSession, isForegroundTransition } from './sessionCheck';
import { signInToServer } from './signInFlow';
import {
  initialSessionState,
  sessionReducer,
  signedOutReasonFor,
  type ServerConnection,
  type SessionCheck,
  type SignedOutReason,
} from './sessionState';
import { SERVER_URL_KEY, clearSessionToken, createSerialQueue, loadStoredSession, saveSessionToken } from './storedSession';
import { replaceSessionToken } from './tokenReplacement';

export type { ServerConnection } from './sessionState';

export interface SessionContextValue {
  /** False until stored data has been read; the splash screen stays up until then. */
  readonly ready: boolean;
  readonly server: ServerConnection | null;
  readonly signedIn: boolean;
  /** The signed-in person; null until the server has confirmed the session in this launch. */
  readonly user: User | null;
  /** Progress of confirming the session with the server; null when signed out. */
  readonly check: SessionCheck | null;
  /** Set when the server ended the session, for a notice on the sign-in screen. */
  readonly signedOutReason: SignedOutReason | null;
  /** Client for the connected server, authenticated while signed in. Null without a server. */
  readonly api: ApiClient | null;
  connect(server: ServerConnection): Promise<void>;
  signIn(credentials: { readonly email: string; readonly password: string }): Promise<ApiResult<User>>;
  signOut(): void;
  /** Asks the server about the session again: pull to refresh, "Try again". */
  refresh(): void;
  /** Records the person's profile after they edit it. */
  updateUser(user: User): void;
  /**
   * Puts the token the server gave this session after a password change in place of the old one,
   * which no longer works, and stores it. Resolves once stored; false when the session had already
   * ended, so there was nothing to replace.
   */
  replaceToken(token: string): Promise<boolean>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

/** Keychain operations run one at a time, in order (see createSerialQueue). */
const enqueue = createSerialQueue();

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(sessionReducer, initialSessionState);
  const { ready, server, auth } = state;
  const serverUrl = server?.url ?? null;
  const token = auth.status === 'signed-in' ? auth.token : null;
  // The current server for async work that outlives a render, such as a sign-in in flight.
  const currentServer = useRef(serverUrl);
  useEffect(() => {
    currentServer.current = serverUrl;
  }, [serverUrl]);
  // The current token, likewise, for a password change in flight. Replacing the token updates it
  // at once (see replaceSessionToken); this keeps it in step with signing in and out.
  const currentToken = useRef(token);
  useEffect(() => {
    currentToken.current = token;
  }, [token]);

  // Launch: clear secrets left by a previous installation, then read the server and its token.
  useEffect(() => {
    let active = true;
    enqueue(() => loadStoredSession(secureStore, installMarker)).then(
      (stored) => {
        if (active) dispatch({ type: 'loaded', url: stored.serverUrl, token: stored.token });
      },
      () => {
        if (active) dispatch({ type: 'loaded', url: null, token: null });
      },
    );
    return () => {
      active = false;
    };
  }, []);

  // A signed-out app keeps no token: this covers signing out, a rejected token and a new server.
  // If the Keychain won't delete it, it's overwritten so the next launch can't sign back in.
  const signedOut = ready && auth.status === 'signed-out';
  useEffect(() => {
    if (signedOut) enqueue(() => clearSessionToken(secureStore));
  }, [signedOut]);
  // Nor the last person's media: downloads, upload copies and cached images (swept at launch too).
  useMediaCaches(signedOut);

  const api = useMemo(
    () =>
      serverUrl === null
        ? null
        : createApiClient({
            baseUrl: serverUrl,
            token,
            userAgent: USER_AGENT,
            onUnauthorized: (rejected, code) => dispatch({ type: 'unauthorized', token: rejected, reason: signedOutReasonFor(code) }),
          }),
    [serverUrl, token],
  );

  // Confirm the session when a check is due: after launch, back in the foreground, or on request.
  const checkDue = auth.status === 'signed-in' && auth.check === 'due';
  useEffect(() => {
    if (!checkDue || token === null || api === null) return;
    dispatch({ type: 'check-started', token, at: Date.now() });
    checkSession(api).then((outcome) => dispatch(actionForCheck(token, outcome)));
  }, [checkDue, token, api]);

  // Coming back to the foreground checks again (the reducer limits how often).
  useEffect(() => {
    let previous: string | null = AppState.currentState ?? null;
    const subscription = AppState.addEventListener('change', (next) => {
      if (isForegroundTransition(previous, next)) dispatch({ type: 'foregrounded', at: Date.now() });
      previous = next;
    });
    return () => subscription.remove();
  }, []);

  const connect = useCallback(async (next: ServerConnection) => {
    await enqueue(() => secureStore.setItem(SERVER_URL_KEY, next.url));
    currentServer.current = next.url;
    dispatch({ type: 'connected', server: next });
  }, []);

  const signIn = useCallback(
    async (credentials: { readonly email: string; readonly password: string }): Promise<ApiResult<User>> => {
      if (serverUrl === null) return { ok: false, error: { kind: 'network' } };
      const result = await signInToServer(serverUrl, credentials, {
        login: (server, details) => login(createApiClient({ baseUrl: server, userAgent: USER_AGENT }), details),
        currentServer: () => currentServer.current,
        saveToken: (server, newToken) => enqueue(() => saveSessionToken(secureStore, installMarker, server, newToken)),
        revoke: (server, newToken) => logout(createApiClient({ baseUrl: server, token: newToken, userAgent: USER_AGENT })),
      });
      if (!result.ok) return result;
      const { user, token: newToken } = result.data;
      dispatch({ type: 'signed-in', server: serverUrl, token: newToken, user, at: Date.now() });
      return { ok: true, data: user };
    },
    [serverUrl],
  );

  const signOut = useCallback(() => {
    dispatch({ type: 'signed-out' });
    // End the session on the server too. Best effort: the token is already gone from this device.
    if (serverUrl !== null && token !== null) {
      logout(createApiClient({ baseUrl: serverUrl, token, userAgent: USER_AGENT })).catch(() => undefined);
    }
  }, [serverUrl, token]);

  const refresh = useCallback(() => dispatch({ type: 'check-requested' }), []);
  const updateUser = useCallback((user: User) => dispatch({ type: 'user-updated', user }), []);

  // `token` is the one this render's API client sends, so it's the one a change made with it replaced.
  const replaceToken = useCallback(
    async (next: string): Promise<boolean> => {
      if (serverUrl === null || token === null) return false;
      return replaceSessionToken(token, next, {
        currentToken,
        swapToken: (previous, replacement) => dispatch({ type: 'token-replaced', previous, token: replacement }),
        saveToken: (replacement) => enqueue(() => saveSessionToken(secureStore, installMarker, serverUrl, replacement)),
      });
    },
    [serverUrl, token],
  );

  const value = useMemo<SessionContextValue>(
    () => ({
      ready,
      server,
      signedIn: auth.status === 'signed-in',
      user: auth.status === 'signed-in' ? auth.user : null,
      check: auth.status === 'signed-in' ? auth.check : null,
      signedOutReason: auth.status === 'signed-out' ? auth.reason : null,
      api,
      connect,
      signIn,
      signOut,
      refresh,
      updateUser,
      replaceToken,
    }),
    [ready, server, auth, api, connect, signIn, signOut, refresh, updateUser, replaceToken],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const session = useContext(SessionContext);
  if (session === null) throw new Error('useSession must be used inside <SessionProvider>');
  return session;
}

/** The API client on screens that need a server (everything after connecting). */
export function useApi(): ApiClient {
  const { api } = useSession();
  if (api === null) throw new Error('useApi needs a connected server');
  return api;
}
