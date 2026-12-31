import type {OrgRole, SessionResponse, User} from '@beacon/core';
import {type QueryClient, queryOptions, useQuery} from '@tanstack/react-query';
import {accountsApi} from './accounts';
import {isUnauthorized} from './http';

export const sessionQueryKey = ['session'] as const;
export const setupQueryKey = ['setup'] as const;

/**
 * The signed-in person and their session (`GET /auth/session`). It fails with 401 when nobody is
 * signed in. Once stale, it is checked again when the window regains focus, so a session revoked
 * elsewhere is noticed.
 */
export const sessionQuery = queryOptions({
  queryKey: sessionQueryKey,
  queryFn: ({signal}) => accountsApi.session(signal),
  staleTime: 60_000
});

/** Whether this Beacon still needs its first-run setup (`GET /setup`). */
export const setupStatusQuery = queryOptions({
  queryKey: setupQueryKey,
  queryFn: ({signal}) => accountsApi.setupStatus(signal),
  staleTime: Infinity
});

/** For route guards: the session from the cache or the server, or null when signed out. */
export async function loadSession(queryClient: QueryClient): Promise<SessionResponse | null> {
  try {
    return await queryClient.ensureQueryData(sessionQuery);
  } catch (error) {
    if (isUnauthorized(error)) return null;
    throw error;
  }
}

/**
 * Queries that don't belong to the signed-in person, so they survive signing in and out: the
 * server's identity, its setup status and (public) invite previews.
 */
const SHARED_QUERIES: ReadonlySet<unknown> = new Set(['health', 'setup', 'invite']);

/** Forgets the session and everything that was loaded on the signed-in person's behalf. */
export function clearAccountData(queryClient: QueryClient): void {
  queryClient.removeQueries({predicate: query => !SHARED_QUERIES.has(query.queryKey[0])});
}

/**
 * When the server answers 401 to any query or mutation while someone is signed in (their session
 * expired or was revoked), clears the account data and calls `onSignedOut`, once. 401s while
 * signed out, such as a failed sign-in, are left to the page that made the request.
 *
 * Returns a function that stops watching.
 */
export function watchForSignOut(queryClient: QueryClient, onSignedOut: () => void): () => void {
  function handle(error: unknown) {
    if (!isUnauthorized(error) || queryClient.getQueryData(sessionQueryKey) === undefined) return;
    clearAccountData(queryClient);
    onSignedOut();
  }
  const stopQueries = queryClient.getQueryCache().subscribe(event => {
    if (event.type === 'updated' && event.action.type === 'error') handle(event.action.error);
  });
  const stopMutations = queryClient.getMutationCache().subscribe(event => {
    if (event.type === 'updated' && event.action.type === 'error') handle(event.action.error);
  });
  return () => {
    stopQueries();
    stopMutations();
  };
}

/** The signed-in person's session. Pages inside the app frame always have one. */
export function useSession(): SessionResponse | undefined {
  return useQuery(sessionQuery).data;
}

export function useCurrentUser(): User | undefined {
  return useSession()?.user;
}

/** Owners and admins run the organisation: they see Admin and can invite people. */
export function isAdminRole(role: OrgRole | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

/**
 * `value` as a path within this app that is safe to return to after signing in, or undefined:
 * other origins (an open redirect) and the sign-in page itself are refused.
 */
export function safeReturnPath(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.startsWith('/')) return undefined;
  let url: URL;
  try {
    url = new URL(value, window.location.origin);
  } catch {
    return undefined;
  }
  if (url.origin !== window.location.origin || url.pathname === '/sign-in') return undefined;
  // Dot segments can normalise to a protocol-relative path ("/.//evil.example" → "//evil.example"),
  // which would name another host wherever it's used as an address.
  if (url.pathname.startsWith('//')) return undefined;
  return `${url.pathname}${url.search}${url.hash}`;
}
