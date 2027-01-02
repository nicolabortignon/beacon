/**
 * Compile-time check that the shared accounts types (./accounts.ts) are exactly the server's
 * OpenAPI contract, as generated into @beacon/api. The web and mobile apps compile against the
 * shared types, so `npm run typecheck` fails here when the contract and the apps drift apart.
 * Nothing in this file exists at runtime.
 */

import type { components, paths } from '@beacon/api';
import type * as Accounts from './accounts';

type Schemas = components['schemas'];

type ListUsers = paths['/api/v1/users']['get'];
type GetDirectoryFacets = paths['/api/v1/users/facets']['get'];
type Query<T> = T extends { parameters: { query?: infer Query } } ? NonNullable<Query> : never;

/** A plain object type, so an interface and the equivalent intersection compare as equal. */
type Flat<T> = { [K in keyof T]: T[K] };

/** True only when `A` and `B` are the same type: no field missing, extra, optional or wider. */
type Same<A, B> =
  (<T>() => T extends Flat<A> ? 1 : 2) extends <T>() => T extends Flat<B> ? 1 : 2 ? true : false;

type Expect<T extends true> = T;

export type AccountsMatchTheContract = [
  Expect<Same<Accounts.ClientKind, Schemas['ClientKind']>>,
  Expect<Same<Accounts.OrgRole, Schemas['OrgRole']>>,
  Expect<Same<Accounts.InviteRole, Schemas['InviteRole']>>,
  Expect<Same<Accounts.UserStatus, Schemas['UserStatus']>>,
  Expect<Same<Accounts.PersonPhoto, Schemas['PersonPhoto']>>,
  Expect<Same<Accounts.UserSummary, Schemas['UserSummary']>>,
  Expect<Same<Accounts.User, Schemas['User']>>,
  Expect<Same<Accounts.UserProfile, Schemas['UserProfile']>>,
  Expect<Same<Accounts.Session, Schemas['Session']>>,
  Expect<Same<Accounts.Invite, Schemas['Invite']>>,
  Expect<Same<Accounts.Page<Accounts.UserSummary>, Schemas['UserPage']>>,
  Expect<Same<Accounts.DirectoryFacet, Schemas['DirectoryFacet']>>,
  Expect<Same<Accounts.DirectoryFacets, Schemas['DirectoryFacets']>>,
  Expect<Same<Accounts.DirectoryFilters, Query<GetDirectoryFacets>>>,
  Expect<Same<Accounts.DirectoryFilters, Pick<Query<ListUsers>, 'department' | 'location'>>>,
  Expect<Same<Accounts.SetupStatus, Schemas['SetupStatus']>>,
  Expect<Same<Accounts.SetupRequest, Schemas['SetupRequest']>>,
  Expect<Same<Accounts.LoginRequest, Schemas['LoginRequest']>>,
  Expect<Same<Accounts.AuthResponse, Schemas['AuthResponse']>>,
  Expect<Same<Accounts.SessionResponse, Schemas['SessionResponse']>>,
  Expect<Same<Accounts.SessionList, Schemas['SessionList']>>,
  Expect<Same<Accounts.RevokeOthersResponse, Schemas['RevokeOthersResponse']>>,
  Expect<Same<Accounts.ChangePasswordRequest, Schemas['ChangePasswordRequest']>>,
  Expect<Same<Accounts.ChangePasswordResponse, Schemas['ChangePasswordResponse']>>,
  Expect<Same<Accounts.PasswordResetLink, Schemas['PasswordResetLink']>>,
  Expect<Same<Accounts.PasswordResetPreview, Schemas['PasswordResetPreview']>>,
  Expect<Same<Accounts.CompletePasswordResetRequest, Schemas['CompletePasswordResetRequest']>>,
  Expect<Same<Accounts.ProfileUpdate, Schemas['ProfileUpdate']>>,
  Expect<Same<Accounts.SetPhotoRequest, Schemas['SetPhotoRequest']>>,
  Expect<Same<Accounts.Theme, Schemas['Theme']>>,
  Expect<Same<Accounts.Preferences, Schemas['Preferences']>>,
  Expect<Same<Accounts.PreferencesUpdate, Schemas['PreferencesUpdate']>>,
  Expect<Same<Accounts.CreateInviteRequest, Schemas['CreateInviteRequest']>>,
  Expect<Same<Accounts.CreateInviteResponse, Schemas['CreateInviteResponse']>>,
  Expect<Same<Accounts.InviteList, Schemas['InviteList']>>,
  Expect<Same<Accounts.InvitePreview, Schemas['InvitePreview']>>,
  Expect<Same<Accounts.PersonInvite, Schemas['PersonInvite']>>,
  Expect<Same<Accounts.AdminPerson, Schemas['AdminPerson']>>,
  Expect<Same<Accounts.AdminPeoplePage, Schemas['AdminPeoplePage']>>,
  Expect<Same<Accounts.ChangeOrgRoleRequest, Schemas['ChangeOrgRoleRequest']>>,
  Expect<Same<Accounts.ImportColumn, Schemas['ImportColumn']>>,
  Expect<Same<Accounts.ImportOutcome, Schemas['ImportOutcome']>>,
  Expect<Same<Accounts.ImportProblem, Schemas['ImportProblem']>>,
  Expect<Same<Accounts.ImportRow, Schemas['ImportRow']>>,
  Expect<Same<Accounts.ImportCounts, Schemas['ImportCounts']>>,
  Expect<Same<Accounts.ImportPeopleRequest, Schemas['ImportPeopleRequest']>>,
  Expect<Same<Accounts.ImportPreview, Schemas['ImportPreview']>>,
  Expect<Same<Accounts.ImportResult, Schemas['ImportResult']>>,
  Expect<Same<Accounts.AcceptInviteRequest, Schemas['AcceptInviteRequest']>>,
  Expect<Same<Accounts.ApiErrorCode, Schemas['ApiErrorCode']>>,
  Expect<Same<Accounts.ApiProblem, Schemas['ApiProblem']>>,
];
