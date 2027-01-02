// Typed calls for the accounts endpoints, compiled against the server's OpenAPI contract as
// generated into @beacon/api (./contract.ts): paths, request bodies, queries and answers. Every
// answer is parsed before screens see it: a malformed answer becomes an `invalid-response` error
// instead of a crash while rendering.

import type { components } from '@beacon/api';
import { directoryFilters } from '@beacon/core';
import { isRecord, type ApiClient, type ApiResult } from './api';
import { contractPath, type QueryParams, type RequestJson, type ResponseJson } from './contract';
import { nullableText, parseEvery, parseList, wholeNumber } from './parsing';
import { parseThemePreference } from './themePreference';

type Schemas = components['schemas'];
type OrgRole = Schemas['OrgRole'];

/** The server's default page size for `GET /users`. */
export const DIRECTORY_PAGE_SIZE = 25;

/** A mobile sign-in: the contract's answer, with the bearer token it sends mobile clients. */
export interface SignedIn {
  readonly user: ResponseJson<'/auth/login', 'post'>['user'];
  readonly token: string;
}

/** `POST /auth/login` as the mobile client, which receives the session token in the body. */
export function login(
  api: ApiClient,
  credentials: { readonly email: string; readonly password: string },
  signal?: AbortSignal,
): Promise<ApiResult<SignedIn>> {
  const body: RequestJson<'/auth/login', 'post'> = { email: credentials.email.trim(), password: credentials.password, client: 'mobile' };
  return api.request<SignedIn>('POST', contractPath('/auth/login'), {
    body,
    signal,
    parse: (data) => {
      if (!isRecord(data) || typeof data.token !== 'string' || data.token === '') return undefined;
      const user = parseUser(data.user);
      return user === undefined ? undefined : { user, token: data.token };
    },
  });
}

/** A password change as the mobile client: how many other devices it signed out, and this session's new token. */
export interface PasswordChanged {
  readonly sessionsEnded: ResponseJson<'/me/password', 'post'>['sessionsEnded'];
  readonly token: string;
}

/**
 * `POST /me/password`. The server ends every other session and gives this one a new token: the old
 * one stops working, so the caller must put the new one in its place (`replaceToken`).
 */
export function changePassword(
  api: ApiClient,
  passwords: RequestJson<'/me/password', 'post'>,
  signal?: AbortSignal,
): Promise<ApiResult<PasswordChanged>> {
  // Passwords are sent exactly as typed: spaces are part of them.
  const body: RequestJson<'/me/password', 'post'> = { currentPassword: passwords.currentPassword, newPassword: passwords.newPassword };
  return api.request<PasswordChanged>('POST', contractPath('/me/password'), {
    body,
    signal,
    parse: (data) => {
      if (!isRecord(data) || typeof data.token !== 'string' || data.token === '') return undefined;
      // The password has changed by now and only the new token works, so a malformed count mustn't
      // lose it: it reads as none.
      const { sessionsEnded } = data;
      const count = typeof sessionsEnded === 'number' && Number.isInteger(sessionsEnded) && sessionsEnded >= 0 ? sessionsEnded : 0;
      return { sessionsEnded: count, token: data.token };
    },
  });
}

/** `GET /auth/session`: who is signed in, or 401 when the token is no longer valid. */
export function getSession(api: ApiClient, signal?: AbortSignal): Promise<ApiResult<ResponseJson<'/auth/session', 'get'>>> {
  return api.request('GET', contractPath('/auth/session'), {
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
  return api.request('POST', contractPath('/auth/logout'), { signal });
}

export function listSessions(api: ApiClient, signal?: AbortSignal): Promise<ApiResult<ResponseJson<'/me/sessions', 'get'>>> {
  return api.request('GET', contractPath('/me/sessions'), {
    signal,
    parse: (data) => {
      // All or nothing: a device missing from this list would look safely signed out.
      const items = isRecord(data) ? parseEvery(data.items, parseSession) : undefined;
      return items === undefined ? undefined : { items };
    },
  });
}

export function revokeSession(api: ApiClient, id: string): Promise<ApiResult<void>> {
  return api.request('DELETE', contractPath('/me/sessions/{id}', { id }));
}

export function revokeOtherSessions(api: ApiClient): Promise<ApiResult<ResponseJson<'/me/sessions/revoke-others', 'post'>>> {
  return api.request('POST', contractPath('/me/sessions/revoke-others'), {
    parse: (data) => (isRecord(data) && typeof data.revoked === 'number' ? { revoked: data.revoked } : undefined),
  });
}

/** `PATCH /users/me` with only the fields that changed. */
export function updateProfile(api: ApiClient, update: RequestJson<'/users/me', 'patch'>): Promise<ApiResult<ResponseJson<'/users/me', 'patch'>>> {
  return api.request('PATCH', contractPath('/users/me'), { body: update, parse: parseUser });
}

/**
 * `PUT /users/me/photo`: makes one of the person's uploads (`POST /uploads`, not on any post) their
 * profile photo. The answer is the person with the new photo; the server deletes the upload.
 */
export function setMyPhoto(api: ApiClient, uploadId: string): Promise<ApiResult<ResponseJson<'/users/me/photo', 'put'>>> {
  const body: RequestJson<'/users/me/photo', 'put'> = { uploadId };
  return api.request('PUT', contractPath('/users/me/photo'), { body, parse: parseUser });
}

/** `DELETE /users/me/photo`: the person without a photo (also when they had none). */
export function removeMyPhoto(api: ApiClient): Promise<ApiResult<ResponseJson<'/users/me/photo', 'delete'>>> {
  return api.request('DELETE', contractPath('/users/me/photo'), { parse: parseUser });
}

/** `GET /me/preferences`: the signed-in person's own preferences, such as their theme. */
export function getPreferences(api: ApiClient, signal?: AbortSignal): Promise<ApiResult<ResponseJson<'/me/preferences', 'get'>>> {
  return api.request('GET', contractPath('/me/preferences'), { signal, parse: parsePreferences });
}

/** `PATCH /me/preferences` with only the fields that changed; the answer is all of them, as saved. */
export function updatePreferences(
  api: ApiClient,
  update: RequestJson<'/me/preferences', 'patch'>,
): Promise<ApiResult<ResponseJson<'/me/preferences', 'patch'>>> {
  return api.request('PATCH', contractPath('/me/preferences'), { body: update, parse: parsePreferences });
}

type UsersQuery = QueryParams<'/users', 'get'>;
type FacetsQuery = QueryParams<'/users/facets', 'get'>;

export interface DirectoryQuery {
  readonly q?: UsersQuery['q'];
  /** Only people in this department (Canopus): left out when empty, or when the server would refuse it. */
  readonly department?: UsersQuery['department'];
  /** Only people in this location, likewise. */
  readonly location?: UsersQuery['location'];
  /** Null for the first page. A cursor continues only the search and filters it came from. */
  readonly cursor?: UsersQuery['cursor'] | null;
  readonly limit?: UsersQuery['limit'];
}

/** `GET /users`: active people matching `q` and the filters, a page at a time. */
export function listUsers(api: ApiClient, query: DirectoryQuery, signal?: AbortSignal): Promise<ApiResult<ResponseJson<'/users', 'get'>>> {
  const filters = directoryFilters(query);
  return api.request('GET', contractPath('/users'), {
    query: {
      q: query.q?.trim(),
      department: filters.department,
      location: filters.location,
      cursor: query.cursor,
      limit: query.limit ?? DIRECTORY_PAGE_SIZE,
    },
    signal,
    parse: (data) => {
      if (!isRecord(data)) return undefined;
      const items = parseList(data.items, parseUserSummary);
      const nextCursor = nullableText(data.nextCursor);
      return items === undefined || nextCursor === undefined ? undefined : { items, nextCursor };
    },
  });
}

/**
 * `GET /users/facets`: the departments and locations to filter the directory by, each with how many
 * people it has. Each list is narrowed by the other filter, so a choice never leads nowhere.
 */
export function getDirectoryFacets(
  api: ApiClient,
  filters: { readonly department?: FacetsQuery['department'] | null; readonly location?: FacetsQuery['location'] | null },
  signal?: AbortSignal,
): Promise<ApiResult<ResponseJson<'/users/facets', 'get'>>> {
  const { department, location } = directoryFilters(filters);
  return api.request('GET', contractPath('/users/facets'), { query: { department, location }, signal, parse: parseDirectoryFacets });
}

/** `GET /users/{id}`: a profile with its manager and direct reports. */
export function getUser(api: ApiClient, id: string, signal?: AbortSignal): Promise<ApiResult<ResponseJson<'/users/{id}', 'get'>>> {
  return api.request('GET', contractPath('/users/{id}', { id }), {
    signal,
    parse: parseUserProfile,
  });
}

// Parsing. Optional fields a server leaves out read as null; text fields of the wrong type make the
// answer malformed. People lists (directory, reports) drop malformed entries, so one bad record
// doesn't hide the rest; the sessions list is all or nothing (see listSessions).

const ORG_ROLES: readonly string[] = ['owner', 'admin', 'member'] satisfies OrgRole[];

/** A profile photo's squares, as the server serves them: its own media paths, never elsewhere. */
const PHOTO_THUMB = /^\/api\/v1\/media\/[0-9a-f-]+\/thumb$/;
const PHOTO_LARGE = /^\/api\/v1\/media\/[0-9a-f-]+\/large$/;

/**
 * A person's profile photo (Canopus): both squares as the server's own media paths. Anything else
 * (no photo, a server from before photos, or something malformed) reads as no photo, so the person
 * still shows, with their initials.
 */
export function parsePersonPhoto(data: unknown): Schemas['PersonPhoto'] | null {
  if (!isRecord(data)) return null;
  const { thumb, large } = data;
  if (typeof thumb !== 'string' || typeof large !== 'string') return null;
  return PHOTO_THUMB.test(thumb) && PHOTO_LARGE.test(large) ? { thumb, large } : null;
}

export function parseUserSummary(data: unknown): Schemas['UserSummary'] | undefined {
  if (!isRecord(data) || typeof data.id !== 'string' || typeof data.displayName !== 'string') return undefined;
  const jobTitle = nullableText(data.jobTitle);
  const department = nullableText(data.department);
  if (jobTitle === undefined || department === undefined) return undefined;
  return { id: data.id, displayName: data.displayName, jobTitle, department, photo: parsePersonPhoto(data.photo) };
}

export function parseUser(data: unknown): Schemas['User'] | undefined {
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

export function parseUserProfile(data: unknown): Schemas['UserProfile'] | undefined {
  const user = parseUser(data);
  if (user === undefined || !isRecord(data)) return undefined;
  const manager = data.manager === null || data.manager === undefined ? null : parseUserSummary(data.manager);
  if (manager === undefined) return undefined;
  return { ...user, manager, reports: parseList(data.reports, parseUserSummary) ?? [] };
}

/**
 * The directory's filter choices, read leniently: they only offer choices, so a malformed one is
 * dropped (as is a second spelling of one already listed, which would repeat it), and a list that
 * isn't one reads as empty. Only an answer that isn't an object is malformed.
 */
export function parseDirectoryFacets(data: unknown): Schemas['DirectoryFacets'] | undefined {
  if (!isRecord(data)) return undefined;
  return { departments: parseFacetList(data.departments), locations: parseFacetList(data.locations) };
}

function parseFacetList(value: unknown): Schemas['DirectoryFacet'][] {
  const seen = new Set<string>();
  return (parseList(value, parseFacet) ?? []).filter((facet) => {
    const key = facet.value.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function parseFacet(data: unknown): Schemas['DirectoryFacet'] | undefined {
  if (!isRecord(data) || typeof data.value !== 'string') return undefined;
  const value = data.value.trim();
  const count = wholeNumber(data.count);
  return value === '' || count === undefined ? undefined : { value, count };
}

/**
 * The person's preferences. A theme this app doesn't know (from a newer server) makes the answer
 * malformed, rather than guessing at one: the device's cached choice stays until a known one arrives.
 * A switch an older server doesn't send reads as on, its default.
 */
export function parsePreferences(data: unknown): Schemas['Preferences'] | undefined {
  if (!isRecord(data)) return undefined;
  const theme = parseThemePreference(data.theme);
  if (theme === undefined) return undefined;
  return {
    theme,
    sharePresence: data.sharePresence !== false,
    shareReadReceipts: data.shareReadReceipts !== false,
  };
}

/**
 * A session needs only its ID: every other field falls back to unknown, so a malformed field never
 * hides a signed-in device. A session not clearly marked as this one counts as another device,
 * which keeps "Sign out of all other devices" available.
 */
export function parseSession(data: unknown): Schemas['Session'] | undefined {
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
