import type {components} from '@beacon/api';
import type {DirectoryFilters} from '@beacon/core';
import {api, contractData} from './api';

type Schemas = components['schemas'];
type SetupBody = Schemas['SetupRequest'];
type LoginBody = Schemas['LoginRequest'];
type ProfileBody = Schemas['ProfileUpdate'];
type PreferencesBody = Schemas['PreferencesUpdate'];
type CreateInviteBody = Schemas['CreateInviteRequest'];
type AcceptInviteBody = Schemas['AcceptInviteRequest'];
type ChangePasswordBody = Schemas['ChangePasswordRequest'];
type CompletePasswordResetBody = Schemas['CompletePasswordResetRequest'];

/**
 * Number of people the directory asks for at a time: 24, which fills whole rows of two, three or
 * four cards (the server's default, 25, left one card alone on a row of three). The server takes up
 * to 100.
 */
export const DIRECTORY_PAGE_SIZE = 24;

/**
 * Beacon's accounts API (v0.0.2). Every call is typed from the server's OpenAPI contract
 * (@beacon/api): its path, method, parameters, body and answer. Writes carry the CSRF header (see
 * lib/api.ts).
 */
export const accountsApi = {
  setupStatus: (signal?: AbortSignal) => contractData(api.GET('/api/v1/setup', {signal})),
  completeSetup: (body: SetupBody) => contractData(api.POST('/api/v1/setup', {body})),

  login: (body: LoginBody) => contractData(api.POST('/api/v1/auth/login', {body})),
  logout: () => contractData(api.POST('/api/v1/auth/logout')),
  session: (signal?: AbortSignal) => contractData(api.GET('/api/v1/auth/session', {signal})),

  sessions: (signal?: AbortSignal) => contractData(api.GET('/api/v1/me/sessions', {signal})),
  revokeSession: (id: string) =>
    contractData(api.DELETE('/api/v1/me/sessions/{id}', {params: {path: {id}}})),
  revokeOtherSessions: () => contractData(api.POST('/api/v1/me/sessions/revoke-others')),
  /** Hadar: every other session ends; this one goes on with a new cookie (Set-Cookie). */
  changePassword: (body: ChangePasswordBody) =>
    contractData(api.POST('/api/v1/me/password', {body})),

  updateProfile: (body: ProfileBody) => contractData(api.PATCH('/api/v1/users/me', {body})),
  preferences: (signal?: AbortSignal) =>
    contractData(api.GET('/api/v1/me/preferences', {signal})),
  updatePreferences: (body: PreferencesBody) =>
    contractData(api.PATCH('/api/v1/me/preferences', {body})),
  // The directory's filters (Canopus) go only when they're set: none means everyone.
  directory: (
    {
      q,
      department,
      location,
      cursor,
      limit = DIRECTORY_PAGE_SIZE
    }: {q?: string; cursor?: string | null; limit?: number} & DirectoryFilters,
    signal?: AbortSignal
  ) =>
    contractData(
      api.GET('/api/v1/users', {
        params: {
          query: {
            q: q || undefined,
            department: department || undefined,
            location: location || undefined,
            cursor: cursor || undefined,
            limit
          }
        },
        signal
      })
    ),
  directoryFacets: ({department, location}: DirectoryFilters, signal?: AbortSignal) =>
    contractData(
      api.GET('/api/v1/users/facets', {
        params: {query: {department: department || undefined, location: location || undefined}},
        signal
      })
    ),
  profile: (id: string, signal?: AbortSignal) =>
    contractData(api.GET('/api/v1/users/{id}', {params: {path: {id}}, signal})),

  createInvite: (body: CreateInviteBody) => contractData(api.POST('/api/v1/invites', {body})),
  invites: (signal?: AbortSignal) => contractData(api.GET('/api/v1/invites', {signal})),
  revokeInvite: (id: string) =>
    contractData(api.DELETE('/api/v1/invites/{id}', {params: {path: {id}}})),
  invitePreview: (token: string, signal?: AbortSignal) =>
    contractData(api.GET('/api/v1/invites/{token}/preview', {params: {path: {token}}, signal})),
  acceptInvite: (token: string, body: AcceptInviteBody) =>
    contractData(api.POST('/api/v1/invites/{token}/accept', {params: {path: {token}}, body})),

  // Hadar: password reset links, public like invites.
  passwordResetPreview: (token: string, signal?: AbortSignal) =>
    contractData(
      api.GET('/api/v1/password-resets/{token}/preview', {params: {path: {token}}, signal})
    ),
  completePasswordReset: (token: string, body: CompletePasswordResetBody) =>
    contractData(
      api.POST('/api/v1/password-resets/{token}/complete', {params: {path: {token}}, body})
    )
};
