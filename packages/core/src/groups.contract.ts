/**
 * Compile-time check that the shared groups, posts and feeds types (./groups.ts) are exactly the
 * server's OpenAPI contract, as generated into @beacon/api. The web and mobile apps compile against
 * the shared types, so `npm run typecheck` fails here when the contract and the apps drift apart.
 * Nothing in this file exists at runtime.
 */

import type { components } from '@beacon/api';
import type * as Accounts from './accounts';
import type * as Engagement from './engagement';
import type * as Groups from './groups';
import type * as Media from './media';

type Schemas = components['schemas'];

/** A plain object type, so an interface and the equivalent intersection compare as equal. */
type Flat<T> = { [K in keyof T]: T[K] };

/** True only when `A` and `B` are the same type: no field missing, extra, optional or wider. */
type Same<A, B> =
  (<T>() => T extends Flat<A> ? 1 : 2) extends <T>() => T extends Flat<B> ? 1 : 2 ? true : false;

type Expect<T extends true> = T;

export type GroupsMatchTheContract = [
  Expect<Same<Groups.GroupPrivacy, Schemas['GroupPrivacy']>>,
  Expect<Same<Groups.GroupPosting, Schemas['GroupPosting']>>,
  Expect<Same<Groups.GroupRole, Schemas['GroupRole']>>,
  Expect<Same<Groups.GroupSummary, Schemas['GroupSummary']>>,
  Expect<Same<Groups.GroupViewer, Schemas['GroupViewer']>>,
  Expect<Same<Groups.Group, Schemas['Group']>>,
  Expect<Same<Groups.GroupRef, Schemas['GroupRef']>>,
  Expect<Same<Groups.GroupMember, Schemas['GroupMember']>>,
  Expect<Same<Groups.JoinRequest, Schemas['JoinRequest']>>,
  Expect<Same<Groups.PostViewer, Schemas['PostViewer']>>,
  Expect<Same<Groups.Post, Schemas['Post']>>,
  Expect<Same<Accounts.Page<Groups.GroupSummary>, Schemas['GroupPage']>>,
  Expect<Same<Accounts.Page<Groups.GroupMember>, Schemas['GroupMemberPage']>>,
  Expect<Same<Groups.CreateGroupRequest, Schemas['CreateGroupRequest']>>,
  Expect<Same<Groups.GroupUpdate, Schemas['GroupUpdate']>>,
  // The contract's Group is an intersection (GroupSummary & …), which only compares as the same
  // type once flattened, so the group in a join answer is checked on its own.
  Expect<Same<Omit<Groups.JoinGroupResponse, 'group'>, Omit<Schemas['JoinGroupResponse'], 'group'>>>,
  Expect<Same<Groups.JoinGroupResponse['group'], Schemas['JoinGroupResponse']['group']>>,
  Expect<Same<Groups.JoinRequestList, Schemas['JoinRequestList']>>,
  Expect<Same<Groups.AddMembersRequest, Schemas['AddMembersRequest']>>,
  Expect<Same<Groups.AddMembersResponse, Schemas['AddMembersResponse']>>,
  Expect<Same<Groups.ChangeRoleRequest, Schemas['ChangeRoleRequest']>>,
  Expect<Same<Groups.CreatePostRequest, Schemas['CreatePostRequest']>>,
  Expect<Same<Groups.UpdatePostRequest, Schemas['UpdatePostRequest']>>,
  Expect<Same<Groups.GroupPostsPage, Schemas['GroupPostsPage']>>,
  Expect<Same<Groups.FeedPage, Schemas['FeedPage']>>,
  Expect<Same<Groups.FeedSeenRequest, Schemas['FeedSeenRequest']>>,
  Expect<Same<Groups.HashtagCount, Schemas['HashtagCount']>>,
  Expect<Same<Groups.HashtagList, Schemas['HashtagList']>>,
  Expect<Same<Groups.HashtagPostsPage, Schemas['HashtagPostsPage']>>,
];

/** Fomalhaut: the admin console for groups. */
export type GroupsAdminMatchesTheContract = [
  Expect<Same<Groups.GroupState, Schemas['GroupState']>>,
  Expect<Same<Groups.AdminGroup, Schemas['AdminGroup']>>,
  Expect<Same<Groups.AdminGroupViewer, Schemas['AdminGroupViewer']>>,
  Expect<Same<Groups.AdminGroupsPage, Schemas['AdminGroupsPage']>>,
  Expect<Same<Groups.AppointGroupAdminRequest, Schemas['AppointGroupAdminRequest']>>,
  Expect<Same<Groups.ChangeGroupPrivacyRequest, Schemas['ChangeGroupPrivacyRequest']>>,
  Expect<Same<Groups.DeleteGroupRequest, Schemas['DeleteGroupRequest']>>,
];

/** Gacrux: required groups. */
export type RequiredGroupsMatchTheContract = [
  Expect<Same<Groups.RequiredScope, Schemas['RequiredScope']>>,
  Expect<Same<Groups.AdminGroupRequirement, Schemas['AdminGroupRequirement']>>,
  Expect<Same<Groups.SetGroupRequirementRequest, Schemas['SetGroupRequirementRequest']>>,
  Expect<Same<Groups.SetGroupRequirementResponse, Schemas['SetGroupRequirementResponse']>>,
  Expect<Same<Groups.GroupRequirementPreview, Schemas['GroupRequirementPreview']>>,
  Expect<Same<Groups.GroupRequirement, Schemas['GroupRequirement']>>,
];

/**
 * The v0.0.4 types a post carries, from ./engagement.ts and ./media.ts. Their endpoints arrive with
 * the engagement and media tracks, which add the rest of those files here.
 */
export type PostPartsMatchTheContract = [
  Expect<Same<Engagement.ReactionType, Schemas['ReactionType']>>,
  Expect<Same<Engagement.ReactionSummary, Schemas['ReactionSummary']>>,
  Expect<Same<Engagement.ReactionSummary['counts'], Schemas['ReactionCounts']>>,
  Expect<Same<Engagement.Poll, Schemas['Poll']>>,
  Expect<Same<Engagement.PollOption, Schemas['PollOption']>>,
  Expect<Same<Engagement.PollViewer, Schemas['PollViewer']>>,
  Expect<Same<Engagement.PollInput, Schemas['PollInput']>>,
  Expect<Same<Media.AttachmentKind, Schemas['AttachmentKind']>>,
  Expect<Same<Media.MediaUrls, Schemas['MediaUrls']>>,
  Expect<Same<Media.Attachment, Schemas['Attachment']>>,
  Expect<Same<Media.AttachmentInput, Schemas['AttachmentInput']>>,
  Expect<Same<Media.LinkPreview, Schemas['LinkPreview']>>,
  Expect<Same<Media.LinkPreviewImage, Schemas['LinkPreviewImage']>>,
];
