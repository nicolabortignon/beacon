/**
 * Beacon accounts API (v0.0.2): request and response shapes shared by the web and mobile apps.
 *
 * Mirrors the contract in docs/plans/2026-12-30-v0.0.2-accounts.md. accounts.contract.ts checks
 * that these are exactly the types generated from the server's OpenAPI contract (@beacon/api).
 * All timestamps are RFC 3339 strings; all IDs are UUIDv7 strings.
 */

export type ClientKind = 'web' | 'mobile';
export type OrgRole = 'owner' | 'admin' | 'member';
export type InviteRole = Exclude<OrgRole, 'owner'>;
export type UserStatus = 'active' | 'deactivated';

export interface UserSummary {
  id: string;
  displayName: string;
  jobTitle: string | null;
  department: string | null;
}

export interface User {
  id: string;
  email: string;
  displayName: string;
  jobTitle: string | null;
  department: string | null;
  location: string | null;
  pronouns: string | null;
  bio: string | null;
  timeZone: string | null;
  orgRole: OrgRole;
  status: UserStatus;
  createdAt: string;
}

/** `GET /users/{id}` adds the reporting line. */
export interface UserProfile extends User {
  manager: UserSummary | null;
  reports: UserSummary[];
}

export interface Session {
  id: string;
  client: ClientKind;
  userAgent: string | null;
  ip: string | null;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  /** True for the session making the request. */
  current: boolean;
}

export interface Invite {
  id: string;
  email: string;
  orgRole: InviteRole;
  invitedBy: UserSummary;
  createdAt: string;
  expiresAt: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

/** `GET /setup` */
export interface SetupStatus {
  needsSetup: boolean;
  orgName: string | null;
}

/** `POST /setup` */
export interface SetupRequest {
  setupToken: string;
  orgName: string;
  owner: { email: string; displayName: string; password: string };
  client: ClientKind;
}

/** `POST /auth/login` */
export interface LoginRequest {
  email: string;
  password: string;
  client: ClientKind;
}

/**
 * Returned by setup, login and invite acceptance. `token` is present only for mobile clients;
 * web clients receive an HttpOnly `beacon_session` cookie instead.
 */
export interface AuthResponse {
  user: User;
  token?: string;
}

/** `GET /auth/session` */
export interface SessionResponse {
  user: User;
  session: Session;
}

/** `GET /me/sessions` */
export interface SessionList {
  items: Session[];
}

/** `POST /me/sessions/revoke-others` */
export interface RevokeOthersResponse {
  revoked: number;
}

/** `PATCH /users/me` */
export type ProfileUpdate = Partial<
  Pick<User, 'displayName' | 'jobTitle' | 'department' | 'location' | 'pronouns' | 'bio' | 'timeZone'>
>;

/**
 * The colour theme the apps use for the signed-in person: `system` (the default) follows the
 * device's light or dark setting; `light` and `dark` override it.
 */
export type Theme = 'system' | 'light' | 'dark';

/** `GET /me/preferences`, and the answer to `PATCH /me/preferences`. Only ever your own. */
export interface Preferences {
  theme: Theme;
}

/** `PATCH /me/preferences`: fields left out stay as they are. */
export type PreferencesUpdate = Partial<Preferences>;

/** `POST /invites` */
export interface CreateInviteRequest {
  email: string;
  orgRole?: InviteRole;
}

export interface CreateInviteResponse {
  invite: Invite;
  inviteUrl: string;
}

/** `GET /invites` */
export interface InviteList {
  items: Invite[];
}

/** `GET /invites/{token}/preview` */
export interface InvitePreview {
  orgName: string;
  email: string;
}

/** `POST /invites/{token}/accept` */
export interface AcceptInviteRequest {
  displayName: string;
  password: string;
  client: ClientKind;
}

export type ApiErrorCode =
  | 'unauthorized'
  | 'invalid_credentials'
  | 'setup_required'
  | 'setup_completed'
  | 'invalid_setup_token'
  | 'invite_invalid'
  | 'invite_expired'
  | 'weak_password'
  | 'email_taken'
  | 'forbidden'
  | 'not_found'
  | 'rate_limited'
  | 'validation_failed'
  // v0.0.3: groups and posts
  | 'group_archived'
  | 'last_admin'
  | 'company_group'
  | 'privacy_widening'
  | 'pin_limit'
  // v0.0.4: engagement and media
  | 'poll_closed'
  | 'upload_too_large'
  | 'storage_full'
  | 'busy'
  // v0.0.6: sample data
  | 'sample_data_busy'
  | 'sample_data_exists'
  // Altair: company announcements
  | 'announcement_exists'
  | 'announcement_limit'
  | 'announcement_ended'
  // Alpheratz: saved posts
  | 'saved_limit'
  // Eltanin: reporting content and moderation
  | 'content_removed'
  | 'case_resolved';

/** RFC 9457 problem details with Beacon's `code` extension. */
export interface ApiProblem {
  type: string;
  title: string;
  status: number;
  detail?: string;
  code?: ApiErrorCode;
  errors?: { field: string; message: string }[];
}

/** Header that every cookie-authenticated unsafe request must send (CSRF guard). */
export const CLIENT_HEADER = 'X-Beacon-Client';
