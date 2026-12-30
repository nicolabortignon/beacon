// Typed calls for the accounts endpoints of the v0.0.2 contract
// (docs/plans/2026-12-30-v0.0.2-accounts.md), with light shape checks so a malformed answer becomes
// an `invalid-response` error instead of a crash while rendering.

import type {
  AuthResponse,
  LoginRequest,
  Page,
  ProfileUpdate,
  RevokeOthersResponse,
  SessionList,
  SessionResponse,
  User,
  UserProfile,
  UserSummary,
} from '@beacon/core';
import { isRecord, type ApiClient, type ApiResult } from './api';

/** The server's default page size for `GET /users`. */
export const DIRECTORY_PAGE_SIZE = 25;

export interface SignedIn {
  readonly user: User;
  readonly token: string;
}

/** `POST /auth/login` as the mobile client, which receives the session token in the body. */
export function login(
  api: ApiClient,
  credentials: { readonly email: string; readonly password: string },
  signal?: AbortSignal,
): Promise<ApiResult<SignedIn>> {
  const body: LoginRequest = { email: credentials.email.trim(), password: credentials.password, client: 'mobile' };
  return api.request<SignedIn>('POST', '/auth/login', {
    body,
    signal,
    parse: (data) => {
      if (!isRecord(data)) return undefined;
      const { user, token } = data as Partial<AuthResponse>;
      return isRecord(user) && typeof token === 'string' && token !== '' ? { user, token } : undefined;
    },
  });
}

/** `GET /auth/session`: who is signed in, or 401 when the token is no longer valid. */
export function getSession(api: ApiClient, signal?: AbortSignal): Promise<ApiResult<SessionResponse>> {
  return api.request('GET', '/auth/session', {
    signal,
    parse: (data) => (isRecord(data) && isRecord(data.user) && isRecord(data.session) ? (data as unknown as SessionResponse) : undefined),
  });
}

/** `POST /auth/logout`: revokes the session whose token is sent. */
export function logout(api: ApiClient, signal?: AbortSignal): Promise<ApiResult<void>> {
  return api.request('POST', '/auth/logout', { signal });
}

export function listSessions(api: ApiClient, signal?: AbortSignal): Promise<ApiResult<SessionList>> {
  return api.request('GET', '/me/sessions', { signal, parse: (data) => (hasItems(data) ? (data as unknown as SessionList) : undefined) });
}

export function revokeSession(api: ApiClient, id: string): Promise<ApiResult<void>> {
  return api.request('DELETE', `/me/sessions/${encodeURIComponent(id)}`);
}

export function revokeOtherSessions(api: ApiClient): Promise<ApiResult<RevokeOthersResponse>> {
  return api.request('POST', '/me/sessions/revoke-others', {
    parse: (data) => (isRecord(data) && typeof data.revoked === 'number' ? (data as unknown as RevokeOthersResponse) : undefined),
  });
}

/** `PATCH /users/me` with only the fields that changed. */
export function updateProfile(api: ApiClient, update: ProfileUpdate): Promise<ApiResult<User>> {
  return api.request('PATCH', '/users/me', { body: update, parse: (data) => (isUser(data) ? data : undefined) });
}

export interface DirectoryQuery {
  readonly q?: string;
  readonly cursor?: string | null;
  readonly limit?: number;
}

/** `GET /users`: active people matching `q`, a page at a time. */
export function listUsers(api: ApiClient, query: DirectoryQuery, signal?: AbortSignal): Promise<ApiResult<Page<UserSummary>>> {
  return api.request('GET', '/users', {
    query: { q: query.q?.trim(), cursor: query.cursor, limit: query.limit ?? DIRECTORY_PAGE_SIZE },
    signal,
    parse: (data) =>
      hasItems(data) && (data.nextCursor === null || typeof data.nextCursor === 'string') ? (data as unknown as Page<UserSummary>) : undefined,
  });
}

/** `GET /users/{id}`: a profile with its manager and direct reports. */
export function getUser(api: ApiClient, id: string, signal?: AbortSignal): Promise<ApiResult<UserProfile>> {
  return api.request('GET', `/users/${encodeURIComponent(id)}`, {
    signal,
    parse: (data) => (isUser(data) && Array.isArray(data.reports) ? (data as unknown as UserProfile) : undefined),
  });
}

function hasItems(data: unknown): data is Record<string, unknown> & { items: unknown[] } {
  return isRecord(data) && Array.isArray(data.items);
}

function isUser(data: unknown): data is User & Record<string, unknown> {
  return isRecord(data) && typeof data.id === 'string' && typeof data.displayName === 'string';
}
