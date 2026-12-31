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
 * Error codes the v0.0.3 groups and posts work added to ./accounts.ts ahead of the server: the
 * v0.0.2 contract in @beacon/api doesn't have them yet. The checks below allow exactly these
 * additions, and no others, until the v0.0.3 server contract lands; then this type and its uses
 * go, and ApiErrorCode and ApiProblem compare as they are.
 */
type PendingV003Codes =
  | 'group_archived'
  | 'last_admin'
  | 'company_group'
  | 'privacy_widening'
  | 'pin_limit';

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
  // Until the v0.0.3 contract lands (see PendingV003Codes): every pending code is in ./accounts.ts,
  // and apart from them the codes are the contract's.
  Expect<Same<Extract<Accounts.ApiErrorCode, PendingV003Codes>, PendingV003Codes>>,
  Expect<Same<Exclude<Accounts.ApiErrorCode, PendingV003Codes>, Schemas['ApiErrorCode']>>,
  Expect<
    Same<
      Accounts.ApiProblem,
      Omit<Schemas['ApiProblem'], 'code'> & { code?: Schemas['ApiErrorCode'] | PendingV003Codes }
    >
  >,
];
