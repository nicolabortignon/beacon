/**
 * Compile-time check that the shared moderation types (./moderation.ts) are exactly the server's
 * OpenAPI contract, as generated into @beacon/api. The web and mobile apps compile against the
 * shared types, so `npm run typecheck` fails here when the contract and the apps drift apart.
 * Nothing in this file exists at runtime.
 */

import type { components } from '@beacon/api';
import type * as Accounts from './accounts';
import type * as Moderation from './moderation';

type Schemas = components['schemas'];

/** A plain object type, so an interface and the equivalent intersection compare as equal. */
type Flat<T> = { [K in keyof T]: T[K] };

/** True only when `A` and `B` are the same type: no field missing, extra, optional or wider. */
type Same<A, B> =
  (<T>() => T extends Flat<A> ? 1 : 2) extends <T>() => T extends Flat<B> ? 1 : 2 ? true : false;

type Expect<T extends true> = T;

export type ModerationMatchesTheContract = [
  Expect<Same<Moderation.ReportReason, Schemas['ReportReason']>>,
  Expect<Same<(typeof Moderation.REPORT_REASONS)[number], Schemas['ReportReason']>>,
  Expect<Same<Moderation.ReportedContentKind, Schemas['ReportedContentKind']>>,
  Expect<Same<Moderation.CreateReportRequest, Schemas['CreateReportRequest']>>,
  Expect<Same<Moderation.Report, Schemas['Report']>>,
  Expect<Same<Moderation.ModerationScope, Schemas['ModerationScope']>>,
  Expect<Same<Moderation.ModerationOverview, Schemas['ModerationOverview']>>,
  Expect<Same<Moderation.CaseStatus, Schemas['CaseStatus']>>,
  Expect<Same<Moderation.CaseOutcome, Schemas['CaseOutcome']>>,
  Expect<Same<Moderation.PlaceKind, Schemas['PlaceKind']>>,
  Expect<Same<Moderation.ModerationPlace, Schemas['ModerationPlace']>>,
  Expect<Same<Moderation.ReasonCount, Schemas['ReasonCount']>>,
  Expect<Same<Moderation.CaseResolution, Schemas['CaseResolution']>>,
  Expect<Same<Moderation.ModerationCaseSummary, Schemas['ModerationCaseSummary']>>,
  Expect<Same<Moderation.ReportedAttachment, Schemas['ReportedAttachment']>>,
  Expect<Same<Moderation.ContentSnapshot, Schemas['ContentSnapshot']>>,
  Expect<Same<Moderation.CaseReport, Schemas['CaseReport']>>,
  Expect<Same<Moderation.LiveState, Schemas['LiveState']>>,
  Expect<Same<Moderation.LiveContent, Schemas['LiveContent']>>,
  Expect<Same<Moderation.ModerationCase, Schemas['ModerationCase']>>,
  Expect<Same<Moderation.ModerationCasesPage, Schemas['ModerationCasesPage']>>,
  Expect<Same<Accounts.Page<Moderation.ModerationCaseSummary>, Schemas['ModerationCasesPage']>>,
  Expect<Same<Moderation.ResolveCaseRequest, Schemas['ResolveCaseRequest']>>,
];
