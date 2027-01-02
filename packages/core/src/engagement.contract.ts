/**
 * Compile-time check that the shared engagement types (./engagement.ts) are exactly the server's
 * OpenAPI contract, as generated into @beacon/api. The web and mobile apps compile against the
 * shared types, so `npm run typecheck` fails here when the contract and the apps drift apart.
 * Nothing in this file exists at runtime.
 */

import type { components } from '@beacon/api';
import type * as Accounts from './accounts';
import type * as Engagement from './engagement';

type Schemas = components['schemas'];

/** A plain object type, so an interface and the equivalent intersection compare as equal. */
type Flat<T> = { [K in keyof T]: T[K] };

/** True only when `A` and `B` are the same type: no field missing, extra, optional or wider. */
type Same<A, B> =
  (<T>() => T extends Flat<A> ? 1 : 2) extends <T>() => T extends Flat<B> ? 1 : 2 ? true : false;

type Expect<T extends true> = T;

export type EngagementMatchesTheContract = [
  Expect<Same<Engagement.ReactionType, Schemas['ReactionType']>>,
  // `counts` is a record of every reaction type; the contract spells out the seven fields.
  Expect<Same<Engagement.ReactionSummary['counts'], Schemas['ReactionCounts']>>,
  Expect<Same<Engagement.ReactionSummary, Schemas['ReactionSummary']>>,
  Expect<Same<Engagement.PostReactionSummary, Schemas['PostReactionSummary']>>,
  Expect<Same<Engagement.SetReactionRequest, Schemas['SetReactionRequest']>>,
  Expect<Same<Engagement.Reactor, Schemas['Reactor']>>,
  Expect<Same<Engagement.ReactorsPage, Schemas['ReactorsPage']>>,
  Expect<Same<Accounts.Page<Engagement.Reactor>, Schemas['ReactorsPage']>>,
  Expect<Same<Engagement.CommentViewer, Schemas['CommentViewer']>>,
  Expect<Same<Engagement.Comment, Schemas['Comment']>>,
  Expect<Same<Engagement.CommentsPage, Schemas['CommentsPage']>>,
  Expect<Same<Engagement.RepliesPage, Schemas['RepliesPage']>>,
  Expect<Same<Engagement.CreateCommentRequest, Schemas['CreateCommentRequest']>>,
  Expect<Same<Engagement.UpdateCommentRequest, Schemas['UpdateCommentRequest']>>,
  Expect<Same<Engagement.SeenPostsRequest, Schemas['SeenPostsRequest']>>,
  Expect<Same<Engagement.SeenByEntry, Schemas['SeenByEntry']>>,
  Expect<Same<Engagement.SeenByPage, Schemas['SeenByPage']>>,
  Expect<Same<Engagement.PollOption, Schemas['PollOption']>>,
  Expect<Same<Engagement.PollViewer, Schemas['PollViewer']>>,
  Expect<Same<Engagement.Poll, Schemas['Poll']>>,
  Expect<Same<Engagement.PollInput, Schemas['PollInput']>>,
  Expect<Same<Engagement.VoteRequest, Schemas['VoteRequest']>>,
  Expect<Same<Engagement.Voter, Schemas['Voter']>>,
  Expect<Same<Engagement.VotersPage, Schemas['VotersPage']>>,
];
