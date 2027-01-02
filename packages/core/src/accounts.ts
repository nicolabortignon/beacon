/**
 * Beacon accounts API (v0.0.2): request and response shapes shared by the web and mobile apps.
 *
 * Mirrors the contract in docs/plans/2026-12-30-v0.0.2-accounts.md. accounts.contract.ts checks
 * that these are exactly the types generated from the server's OpenAPI contract (@beacon/api).
 * All timestamps are RFC 3339 strings; all IDs are UUIDv7 strings.
 */

import type { OrgLogo } from './organisation';

export type ClientKind = 'web' | 'mobile';
export type OrgRole = 'owner' | 'admin' | 'member';
export type InviteRole = Exclude<OrgRole, 'owner'>;
/**
 * `invited`: asked to join, not joined yet. Invited people appear only in the admin console
 * (Enif); everywhere else lists active people.
 */
export type UserStatus = 'active' | 'invited' | 'deactivated';

/**
 * A person's profile photo (Canopus), square, cropped from the centre: paths under the server's
 * origin, served to anyone signed in while it's the person's photo. A new photo has new paths, so
 * clients may keep each as long as they like (the server answers `private, max-age=31536000,
 * immutable`). `null` wherever a person has none: show their initials.
 */
export interface PersonPhoto {
  /** 128 × 128 px, for lists and small avatars. */
  thumb: string;
  /** Up to 512 × 512 px (smaller when the photo was), for the profile. */
  large: string;
}

export interface UserSummary {
  id: string;
  displayName: string;
  jobTitle: string | null;
  department: string | null;
  photo: PersonPhoto | null;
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
  photo: PersonPhoto | null;
}

/**
 * `PUT /users/me/photo`: one of the caller's uploads (`POST /uploads`) that no post has, a JPEG,
 * PNG, GIF or WebP at least 128 px on each side. The answer is the caller's `User` with the new
 * photo; `DELETE /users/me/photo` answers it without one. Owners and admins remove someone else's
 * with `DELETE /users/{id}/photo` (204, audited as `user.photo_removed`).
 */
export interface SetPhotoRequest {
  uploadId: string;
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

/**
 * The People directory's filters (Canopus): one department and one location, for `GET /users`
 * (with `q`, `cursor` and `limit`) and `GET /users/facets`. Each is trimmed and matched whatever
 * its case; empty or absent means no filter. At most 100 characters, without control characters,
 * else `422 validation_failed` on that parameter. A `nextCursor` works only with the search and
 * filters it came from (`422` on `cursor` otherwise).
 */
export interface DirectoryFilters {
  department?: string;
  location?: string;
}

/** A value of a directory filter, and how many active people have it. */
export interface DirectoryFacet {
  /** As most of the people counted spell it: spellings that differ only in case are one value. */
  value: string;
  count: number;
}

/**
 * `GET /users/facets?department=&location=`: the choices for the directory's filters. Each list
 * is narrowed only by the other's filter (the departments of people in the location chosen, the
 * locations of people in the department chosen), so no choice leads to an empty list. People
 * without a value aren't counted. Each list holds its 500 largest values, in name order.
 */
export interface DirectoryFacets {
  departments: DirectoryFacet[];
  locations: DirectoryFacet[];
}

/** `GET /setup`: anyone may ask, signed in or not. */
export interface SetupStatus {
  needsSetup: boolean;
  orgName: string | null;
  /** The organisation's logo, or null: show Beacon's wordmark instead (see `orgBrand`). */
  orgLogo: OrgLogo | null;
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
 * web clients receive an HttpOnly session cookie instead (`__Host-beacon_session` over HTTPS,
 * `beacon_session` over plain HTTP).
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

/**
 * `POST /me/password` (Hadar). The confirmation is the client's to check: the server takes the
 * current password and the new one.
 */
export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

/**
 * The password was changed: every other session ended. `token` is the session's new bearer
 * token, for mobile clients only (the old one no longer works); web clients get a new cookie.
 */
export interface ChangePasswordResponse {
  sessionsEnded: number;
  token?: string;
}

/**
 * `POST /admin/people/{id}/password-reset` (Hadar): a reset link, shown once. It works once, until
 * `expiresAt` (a day), while its creator could still create it.
 */
export interface PasswordResetLink {
  resetUrl: string;
  expiresAt: string;
}

/** `GET /password-resets/{token}/preview`: whose account a reset link is for. */
export interface PasswordResetPreview {
  orgName: string;
  email: string;
  displayName: string;
}

/** `POST /password-resets/{token}/complete`: answered like sign-in (`AuthResponse`). */
export interface CompletePasswordResetRequest {
  newPassword: string;
  client: ClientKind;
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
  /**
   * "Show when I'm active": off, you read as not active to everyone, at once; you still see
   * others. On to begin with.
   */
  sharePresence: boolean;
  /**
   * "Send read receipts": off, people can't see when you've read their messages, and you can't see
   * when they've read yours. On to begin with.
   */
  shareReadReceipts: boolean;
}

/** `PATCH /me/preferences`: fields left out stay as they are. */
export type PreferencesUpdate = Partial<Preferences>;

/** `POST /invites` */
export interface CreateInviteRequest {
  email: string;
  orgRole?: InviteRole;
  /** The name to suggest when they accept, where they can change it. */
  displayName?: string;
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
  /** The name given when they were invited, to suggest; `null` if none was. */
  displayName: string | null;
}

/** An invited person's latest invite, in the admin console. */
export interface PersonInvite {
  id: string;
  invitedBy: UserSummary;
  createdAt: string;
  expiresAt: string;
  /**
   * False once the link no longer works: expired, its sender was deactivated, or its sender no
   * longer holds a role that may send it (an admin link from someone no longer an owner).
   */
  usable: boolean;
}

/** A person as the admin console lists them (`GET /admin/people`, Enif). */
export interface AdminPerson {
  id: string;
  email: string;
  /** `null` for an invited person whose name isn't known yet. */
  displayName: string | null;
  jobTitle: string | null;
  department: string | null;
  /** Their profile photo; owners and admins can remove it (`DELETE /users/{id}/photo`). */
  photo: PersonPhoto | null;
  orgRole: OrgRole;
  status: UserStatus;
  /** When they joined, or for invited people, when they were first invited. */
  createdAt: string;
  deactivatedAt: string | null;
  /** When they last used Beacon, from their signed-in devices; `null` if not known. */
  lastActiveAt: string | null;
  /** Made-up people from sample data: listed, never changed. */
  isSample: boolean;
  /** An invited person's latest invite; `null` for everyone else. */
  invite: PersonInvite | null;
  /**
   * When their pending password reset link stops working (Hadar); `null` when there's none. Who
   * may create one may revoke it (`DELETE /admin/people/{id}/password-reset`).
   */
  passwordResetExpiresAt: string | null;
}

/** `GET /admin/people`: by name (people without a name yet by their email address). */
export interface AdminPeoplePage extends Page<AdminPerson> {
  /** Active owners (sample people never count). The organisation always keeps one. */
  activeOwners: number;
}

/** `PUT /admin/people/{id}/role` */
export interface ChangeOrgRoleRequest {
  orgRole: OrgRole;
}

/** The admin console's filters for `GET /admin/people`. */
export interface AdminPeopleFilters {
  q?: string;
  status?: UserStatus;
  role?: OrgRole;
}

/** A column an import reads (`email` is required). */
export type ImportColumn =
  | 'email'
  | 'name'
  | 'title'
  | 'department'
  | 'location'
  | 'managerEmail'
  | 'role';

/** What importing a row does. */
export type ImportOutcome = 'create' | 'update' | 'unchanged' | 'problem';

/** Something in a row to fix before the file can be imported. */
export interface ImportProblem {
  /** The cell at fault; `null` for the row as a whole. */
  column: ImportColumn | null;
  message: string;
}

/** A row of an imported file, and what importing it does. */
export interface ImportRow {
  /** The file's line where the row starts (the header is line 1). */
  line: number;
  email: string;
  /** The name it gives, or the person's own. */
  name: string | null;
  outcome: ImportOutcome;
  /** What it sets on someone new, or changes on someone already in Beacon. */
  changes: ImportColumn[];
  /** Whether they get a new invite link: everyone new, and invited people whose link changes. */
  newLink: boolean;
  problems: ImportProblem[];
  /** What the row says that's left as it is, and why. */
  notes: string[];
}

export interface ImportCounts {
  create: number;
  update: number;
  unchanged: number;
  problem: number;
}

/** `POST /admin/people/import/preview` and `POST /admin/people/import` */
export interface ImportPeopleRequest {
  /** The CSV file's text: UTF-8, at most 1 MiB. */
  csv: string;
}

/** What importing a file would do (`POST /admin/people/import/preview`). */
export interface ImportPreview {
  rows: ImportRow[];
  counts: ImportCounts;
}

/** What an import did (`POST /admin/people/import`). */
export interface ImportResult extends ImportPreview {
  /** Invite links sent: one per new person, and per invited person given a new link. */
  invitesSent: number;
  /** The result file: email, name, result, invite link, link expires. The links are nowhere else. */
  resultCsv: string;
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
  // Enif: the admin console for people
  | 'last_owner'
  // Alpheratz: saved posts
  | 'saved_limit'
  // Eltanin: reporting content and moderation
  | 'content_removed'
  | 'case_resolved'
  // Gacrux: required groups
  | 'required_group'
  // Hadar: password change and reset links
  | 'password_changed'
  | 'reset_link_invalid';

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
