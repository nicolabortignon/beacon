/**
 * Compile-time check that the shared accounts types (./accounts.ts) are exactly the server's
 * OpenAPI contract, as generated into @beacon/api. The web and mobile apps compile against the
 * shared types, so `npm run typecheck` fails here when the contract and the apps drift apart.
 * Nothing in this file exists at runtime.
 */

import type { components } from '@beacon/api';
import type * as Accounts from './accounts';

type Schemas = components['schemas'];

/** A plain object type, so an interface and the equivalent intersection compare as equal. */
type Flat<T> = { [K in keyof T]: T[K] };

/** True only when `A` and `B` are the same type: no field missing, extra, optional or wider. */
type Same<A, B> =
  (<T>() => T extends Flat<A> ? 1 : 2) extends <T>() => T extends Flat<B> ? 1 : 2 ? true : false;

type Expect<T extends true> = T;

/**
 * The v0.0.3 error codes (groups and posts, docs/plans/2026-12-31-v0.0.3-groups-posts.md) are in the
 * shared types ahead of the server's v0.0.3 contract, which the integration branch doesn't have yet.
 * Until that contract lands and @beacon/api is regenerated from it, the check allows exactly these
 * extra codes and nothing else. Remove PendingV003ErrorCodes then: the plain checks apply again.
 */
type PendingV003ErrorCodes = 'group_archived' | 'last_admin' | 'company_group' | 'privacy_widening' | 'pin_limit';
type ContractErrorCode = Schemas['ApiErrorCode'] | PendingV003ErrorCodes;
type ContractProblem = Omit<Schemas['ApiProblem'], 'code'> & { code?: ContractErrorCode };

export type AccountsMatchTheContract = [
  Expect<Same<Accounts.ClientKind, Schemas['ClientKind']>>,
  Expect<Same<Accounts.OrgRole, Schemas['OrgRole']>>,
  Expect<Same<Accounts.InviteRole, Schemas['InviteRole']>>,
  Expect<Same<Accounts.UserStatus, Schemas['UserStatus']>>,
  Expect<Same<Accounts.UserSummary, Schemas['UserSummary']>>,
  Expect<Same<Accounts.User, Schemas['User']>>,
  Expect<Same<Accounts.UserProfile, Schemas['UserProfile']>>,
  Expect<Same<Accounts.Session, Schemas['Session']>>,
  Expect<Same<Accounts.Invite, Schemas['Invite']>>,
  Expect<Same<Accounts.Page<Accounts.UserSummary>, Schemas['UserPage']>>,
  Expect<Same<Accounts.SetupStatus, Schemas['SetupStatus']>>,
  Expect<Same<Accounts.SetupRequest, Schemas['SetupRequest']>>,
  Expect<Same<Accounts.LoginRequest, Schemas['LoginRequest']>>,
  Expect<Same<Accounts.AuthResponse, Schemas['AuthResponse']>>,
  Expect<Same<Accounts.SessionResponse, Schemas['SessionResponse']>>,
  Expect<Same<Accounts.SessionList, Schemas['SessionList']>>,
  Expect<Same<Accounts.RevokeOthersResponse, Schemas['RevokeOthersResponse']>>,
  Expect<Same<Accounts.ProfileUpdate, Schemas['ProfileUpdate']>>,
  Expect<Same<Accounts.CreateInviteRequest, Schemas['CreateInviteRequest']>>,
  Expect<Same<Accounts.CreateInviteResponse, Schemas['CreateInviteResponse']>>,
  Expect<Same<Accounts.InviteList, Schemas['InviteList']>>,
  Expect<Same<Accounts.InvitePreview, Schemas['InvitePreview']>>,
  Expect<Same<Accounts.AcceptInviteRequest, Schemas['AcceptInviteRequest']>>,
  Expect<Same<Accounts.ApiErrorCode, ContractErrorCode>>,
  Expect<Same<Accounts.ApiProblem, ContractProblem>>,
];
