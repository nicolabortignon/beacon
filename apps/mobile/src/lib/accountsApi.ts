// Typed calls for the accounts endpoints of the v0.0.2 contract
// (docs/plans/2026-12-30-v0.0.2-accounts.md). Every answer is parsed before screens see it: a
// malformed answer becomes an `invalid-response` error instead of a crash while rendering.

import type {
  LoginRequest,
  OrgRole,
  Page,
  ProfileUpdate,
  RevokeOthersResponse,
  Session,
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
      if (!isRecord(data) || typeof data.token !== 'string' || data.token === '') return undefined;
      const user = parseUser(data.user);
      return user === undefined ? undefined : { user, token: data.token };
    },
  });
}

/** `GET /auth/session`: who is signed in, or 401 when the token is no longer valid. */
export function getSession(api: ApiClient, signal?: AbortSignal): Promise<ApiResult<SessionResponse>> {
  return api.request('GET', '/auth/session', {
    signal,
    parse: (data) => {
      if (!isRecord(data)) return undefined;
      const user = parseUser(data.user);
      const session = parseSession(data.session);
      return user === undefined || session === undefined ? undefined : { user, session };
    },
  });
}

/** `POST /auth/logout`: revokes the session whose token is sent. */
export function logout(api: ApiClient, signal?: AbortSignal): Promise<ApiResult<void>> {
  return api.request('POST', '/auth/logout', { signal });
}

export function listSessions(api: ApiClient, signal?: AbortSignal): Promise<ApiResult<SessionList>> {
  return api.request('GET', '/me/sessions', {
    signal,
    parse: (data) => {
      // All or nothing: a device missing from this list would look safely signed out.
      const items = isRecord(data) ? parseEvery(data.items, parseSession) : undefined;
      return items === undefined ? undefined : { items };
    },
  });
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
  return api.request('PATCH', '/users/me', { body: update, parse: parseUser });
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
    parse: (data) => {
      if (!isRecord(data)) return undefined;
      const items = parseList(data.items, parseUserSummary);
      const nextCursor = nullableText(data.nextCursor);
      return items === undefined || nextCursor === undefined ? undefined : { items, nextCursor };
    },
  });
}

/** `GET /users/{id}`: a profile with its manager and direct reports. */
export function getUser(api: ApiClient, id: string, signal?: AbortSignal): Promise<ApiResult<UserProfile>> {
  return api.request('GET', `/users/${encodeURIComponent(id)}`, {
    signal,
    parse: parseUserProfile,
  });
}

// Parsing. Optional fields a server leaves out read as null; text fields of the wrong type make the
// answer malformed. People lists (directory, reports) drop malformed entries, so one bad record
// doesn't hide the rest; the sessions list is all or nothing (see listSessions).

/** Missing or null is null; text is text; anything else is malformed (undefined). */
function nullableText(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  return typeof value === 'string' ? value : undefined;
}

/** The entries that parse, or undefined when `value` isn't a list. */
function parseList<T>(value: unknown, parseItem: (item: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((item: unknown) => {
    const parsed = parseItem(item);
    return parsed === undefined ? [] : [parsed];
  });
}

/** Every entry parsed, or undefined when `value` isn't a list or any entry fails. */
function parseEvery<T>(value: unknown, parseItem: (item: unknown) => T | undefined): T[] | undefined {
  const parsed = parseList(value, parseItem);
  return parsed !== undefined && Array.isArray(value) && parsed.length === value.length ? parsed : undefined;
}

const ORG_ROLES: readonly string[] = ['owner', 'admin', 'member'] satisfies OrgRole[];

export function parseUserSummary(data: unknown): UserSummary | undefined {
  if (!isRecord(data) || typeof data.id !== 'string' || typeof data.displayName !== 'string') return undefined;
  const jobTitle = nullableText(data.jobTitle);
  const department = nullableText(data.department);
  if (jobTitle === undefined || department === undefined) return undefined;
  return { id: data.id, displayName: data.displayName, jobTitle, department };
}

export function parseUser(data: unknown): User | undefined {
  const summary = parseUserSummary(data);
  if (summary === undefined || !isRecord(data) || typeof data.email !== 'string') return undefined;
  const location = nullableText(data.location);
  const pronouns = nullableText(data.pronouns);
  const bio = nullableText(data.bio);
  const timeZone = nullableText(data.timeZone);
  if (location === undefined || pronouns === undefined || bio === undefined || timeZone === undefined) return undefined;
  return {
    ...summary,
    email: data.email,
    location,
    pronouns,
    bio,
    timeZone,
    // A role or status from a newer server reads as the plainest one; only the server decides
    // what someone may do.
    orgRole: typeof data.orgRole === 'string' && ORG_ROLES.includes(data.orgRole) ? (data.orgRole as OrgRole) : 'member',
    status: data.status === 'deactivated' ? 'deactivated' : 'active',
    createdAt: typeof data.createdAt === 'string' ? data.createdAt : '',
  };
}

export function parseUserProfile(data: unknown): UserProfile | undefined {
  const user = parseUser(data);
  if (user === undefined || !isRecord(data)) return undefined;
  const manager = data.manager === null || data.manager === undefined ? null : parseUserSummary(data.manager);
  if (manager === undefined) return undefined;
  return { ...user, manager, reports: parseList(data.reports, parseUserSummary) ?? [] };
}

/**
 * A session needs only its ID: every other field falls back to unknown, so a malformed field never
 * hides a signed-in device. A session not clearly marked as this one counts as another device,
 * which keeps "Sign out of all other devices" available.
 */
export function parseSession(data: unknown): Session | undefined {
  if (!isRecord(data) || typeof data.id !== 'string') return undefined;
  const text = (value: unknown) => (typeof value === 'string' ? value : null);
  const time = (value: unknown) => (typeof value === 'string' ? value : '');
  return {
    id: data.id,
    client: data.client === 'mobile' ? 'mobile' : 'web',
    userAgent: text(data.userAgent),
    ip: text(data.ip),
    createdAt: time(data.createdAt),
    lastSeenAt: time(data.lastSeenAt),
    expiresAt: time(data.expiresAt),
    current: data.current === true,
  };
}
