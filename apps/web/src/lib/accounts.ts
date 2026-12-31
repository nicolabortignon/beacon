import type {
  AcceptInviteRequest,
  AuthResponse,
  CreateInviteRequest,
  CreateInviteResponse,
  InviteList,
  InvitePreview,
  LoginRequest,
  Page,
  ProfileUpdate,
  RevokeOthersResponse,
  SessionList,
  SessionResponse,
  SetupRequest,
  SetupStatus,
  User,
  UserProfile,
  UserSummary
} from '@beacon/core';
import {apiFetch} from './http';

/** Number of people the directory asks for at a time. */
export const DIRECTORY_PAGE_SIZE = 25;

const segment = (value: string) => encodeURIComponent(value);

/**
 * Beacon's accounts API (v0.0.2), typed from the shared contract in @beacon/core. Every call goes
 * through `apiFetch`, so writes carry the CSRF header.
 */
export const accountsApi = {
  setupStatus: (signal?: AbortSignal) => apiFetch<SetupStatus>('/setup', {signal}),
  completeSetup: (body: SetupRequest) =>
    apiFetch<AuthResponse>('/setup', {method: 'POST', body}),

  login: (body: LoginRequest) => apiFetch<AuthResponse>('/auth/login', {method: 'POST', body}),
  logout: () => apiFetch<void>('/auth/logout', {method: 'POST'}),
  session: (signal?: AbortSignal) => apiFetch<SessionResponse>('/auth/session', {signal}),

  sessions: (signal?: AbortSignal) => apiFetch<SessionList>('/me/sessions', {signal}),
  revokeSession: (id: string) =>
    apiFetch<void>(`/me/sessions/${segment(id)}`, {method: 'DELETE'}),
  revokeOtherSessions: () =>
    apiFetch<RevokeOthersResponse>('/me/sessions/revoke-others', {method: 'POST'}),

  updateProfile: (body: ProfileUpdate) =>
    apiFetch<User>('/users/me', {method: 'PATCH', body}),
  directory: (
    {q, cursor, limit = DIRECTORY_PAGE_SIZE}: {q?: string; cursor?: string | null; limit?: number},
    signal?: AbortSignal
  ) => apiFetch<Page<UserSummary>>('/users', {query: {q, cursor, limit}, signal}),
  profile: (id: string, signal?: AbortSignal) =>
    apiFetch<UserProfile>(`/users/${segment(id)}`, {signal}),

  createInvite: (body: CreateInviteRequest) =>
    apiFetch<CreateInviteResponse>('/invites', {method: 'POST', body}),
  invites: (signal?: AbortSignal) => apiFetch<InviteList>('/invites', {signal}),
  revokeInvite: (id: string) => apiFetch<void>(`/invites/${segment(id)}`, {method: 'DELETE'}),
  invitePreview: (token: string, signal?: AbortSignal) =>
    apiFetch<InvitePreview>(`/invites/${segment(token)}/preview`, {signal}),
  acceptInvite: (token: string, body: AcceptInviteRequest) =>
    apiFetch<AuthResponse>(`/invites/${segment(token)}/accept`, {method: 'POST', body})
};
