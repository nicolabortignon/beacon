// What groups, posts and members show and offer, without React. Actions come from the server's
// `viewer` flags and are never worked out again here; the one exception is "Remove from group",
// which the plan has clients decide from roles (its rules table), with the server having the final
// say. Leaving and removing also need to know which member is the person. Copy is British English.
// Pure, so it can be unit-tested in Node.

import type { Group, GroupMember, GroupPosting, GroupPrivacy, GroupRef, GroupRole, GroupSummary, Post } from '@beacon/core';
import { formatTimeAgo, parseTime } from './time';

export const PRIVACY_OPTIONS: readonly GroupPrivacy[] = ['open', 'closed', 'secret'];
export const POSTING_OPTIONS: readonly GroupPosting[] = ['members', 'admins'];
export const ROLE_ORDER: readonly GroupRole[] = ['admin', 'moderator', 'member'];

export function privacyLabel(privacy: GroupPrivacy): string {
  switch (privacy) {
    case 'open':
      return 'Open';
    case 'closed':
      return 'Closed';
    case 'secret':
      return 'Secret';
  }
}

/** Who can find the group and read its posts. */
export function privacyDescription(privacy: GroupPrivacy): string {
  switch (privacy) {
    case 'open':
      return 'Anyone in your organisation can find the group, join it and read its posts.';
    case 'closed':
      return 'Anyone can find the group and see who’s in it. Only members can read its posts, and people ask to join.';
    case 'secret':
      return 'Only members can find the group and read its posts. People join when a group admin or moderator adds them.';
  }
}

export function postingDescription(posting: GroupPosting): string {
  return posting === 'members' ? 'Every member can post.' : 'Only admins and moderators can post.';
}

export function postingLabel(posting: GroupPosting): string {
  return posting === 'members' ? 'All members' : 'Admins and moderators';
}

export function roleLabel(role: GroupRole): string {
  switch (role) {
    case 'admin':
      return 'Admin';
    case 'moderator':
      return 'Moderator';
    case 'member':
      return 'Member';
  }
}

export function memberCountLabel(count: number): string {
  return count === 1 ? '1 member' : `${count.toLocaleString('en-GB')} members`;
}

/** Metadata under a group's name in lists: "Closed · 12 members · last post 3 hours ago". */
export function groupMeta(group: GroupSummary, now: number): string {
  const parts = [privacyLabel(group.privacy), memberCountLabel(group.memberCount)];
  const lastPost = parseTime(group.lastPostAt);
  if (group.archivedAt !== null) parts.push('archived');
  else if (lastPost !== null) parts.push(`last post ${formatTimeAgo(lastPost, now)}`);
  return parts.join(' · ');
}

/** The composer's "who can see this" line, stated before posting. */
export function audienceLine(group: Pick<GroupRef, 'name' | 'privacy'>): string {
  switch (group.privacy) {
    case 'open':
      return 'Everyone in your organisation can see this post.';
    case 'closed':
      return `Only members of ‘${group.name}’ can see this post.`;
    case 'secret':
      return `Only members of ‘${group.name}’ can see this post or find the group.`;
  }
}

// The group header

export type MembershipAction = 'join' | 'request' | 'cancel-request';

/** The one membership button in a group's header, from the viewer flags. */
export function membershipAction(group: Pick<Group, 'viewer'>): MembershipAction | null {
  if (group.viewer.pendingRequest) return 'cancel-request';
  if (group.viewer.canJoin) return 'join';
  if (group.viewer.canRequest) return 'request';
  return null;
}

/**
 * What decides which of the group's posts the person can read and act on: their role, and whether
 * they may post. When it changes (a request approved, a role changed), the posts load again.
 */
export function postsAccess(group: Pick<Group, 'viewerRole' | 'viewer'>): string {
  return `${group.viewerRole ?? 'none'}:${group.viewer.canPost ? 'post' : 'read'}`;
}

/** Why the person can't post in the group, when the server says they can't; null when they can. */
export function postingBlockedReason(group: Pick<Group, 'viewer' | 'archivedAt' | 'posting'>): string | null {
  if (group.viewer.canPost) return null;
  if (group.archivedAt !== null) return 'This group is archived, so nobody can post in it.';
  if (group.posting === 'admins') return 'Only admins and moderators can post in this group.';
  return 'You can’t post in this group.';
}

/**
 * Whether a group the server sent means the posts must load again: the person's access changed
 * since `previousAccess` (null before the first load), and the feed didn't find out first itself.
 */
export function postsNeedReload(previousAccess: string | null, group: Pick<Group, 'viewerRole' | 'viewer'>, feedIsCurrent: boolean): boolean {
  return previousAccess !== null && previousAccess !== postsAccess(group) && !feedIsCurrent;
}

export type GroupMenuAction = 'edit' | 'archive' | 'unarchive' | 'leave';

/**
 * The group's "More" sheet, from the viewer flags. Leaving removes the person by their ID, so it
 * waits until the app knows who they are (after a cold start offline, it may not yet).
 */
export function groupMenuActions(group: Pick<Group, 'viewer' | 'archivedAt'>, viewerKnown: boolean): GroupMenuAction[] {
  const actions: GroupMenuAction[] = [];
  if (group.viewer.canEdit) actions.push('edit');
  if (group.viewer.canArchive) actions.push(group.archivedAt === null ? 'archive' : 'unarchive');
  if (group.viewer.canLeave && viewerKnown) actions.push('leave');
  return actions;
}

/** Confirming "Leave group": what coming back takes. */
export function leaveGroupMessage(privacy: GroupPrivacy): string {
  switch (privacy) {
    case 'open':
      return 'Its posts will leave your feed. You can join again at any time.';
    case 'closed':
      return 'Its posts will leave your feed. To come back, you’ll need to ask to join.';
    case 'secret':
      return 'Its posts will leave your feed, and you won’t be able to find it. To come back, someone will need to add you.';
  }
}

/** Confirming "Remove from group": what coming back takes for them. Nobody asks to join a secret group. */
export function removeMemberMessage(privacy: GroupPrivacy): string {
  switch (privacy) {
    case 'open':
      return 'They can join again at any time.';
    case 'closed':
      return 'To come back, they’ll need to ask to join or be added again.';
    case 'secret':
      return 'To come back, someone will need to add them again.';
  }
}

// Posts

export type PostMenuAction = 'edit' | 'pin' | 'unpin' | 'delete';

/** A post's "More" sheet, from its viewer flags. */
export function postMenuActions(post: Pick<Post, 'viewer' | 'pinned'>): PostMenuAction[] {
  const actions: PostMenuAction[] = [];
  if (post.viewer.canEdit) actions.push('edit');
  if (post.viewer.canPin) actions.push(post.pinned ? 'unpin' : 'pin');
  if (post.viewer.canDelete) actions.push('delete');
  return actions;
}

// Members

/**
 * Whether to offer "Remove from group", following the plan's rules table: group admins can remove
 * anyone, moderators can remove members only. Nobody is removed from the company group, and people
 * leave rather than remove themselves.
 */
export function canRemoveMember(group: Pick<GroupSummary, 'isCompany' | 'viewerRole'>, member: GroupMember, viewerId: string | null): boolean {
  if (group.isCompany || member.user.id === viewerId) return false;
  if (group.viewerRole === 'admin') return true;
  return group.viewerRole === 'moderator' && member.role === 'member';
}

export type MemberAction =
  | { readonly kind: 'profile' }
  | { readonly kind: 'set-role'; readonly role: GroupRole }
  /** A role change on the person's own row. The server refuses it for the last admin. */
  | { readonly kind: 'step-down'; readonly role: GroupRole }
  | { readonly kind: 'remove' }
  /** On the person's own row: the group's own "Leave group", never "Remove". */
  | { readonly kind: 'leave' };

/**
 * A member's sheet: their profile, role changes when the viewer may change roles (on their own row,
 * stepping down), and removal, or leaving on their own row. Until the app knows who the person is,
 * their own row can't be told apart, so nobody can be removed and nobody can leave from here.
 */
export function memberActions(group: Group, member: GroupMember, viewerId: string | null): MemberAction[] {
  const actions: MemberAction[] = [{ kind: 'profile' }];
  const own = viewerId !== null && member.user.id === viewerId;
  if (group.viewer.canChangeRoles) {
    for (const role of ROLE_ORDER) if (role !== member.role) actions.push(own ? { kind: 'step-down', role } : { kind: 'set-role', role });
  }
  if (own) {
    if (group.viewer.canLeave) actions.push({ kind: 'leave' });
  } else if (viewerId !== null && canRemoveMember(group, member, viewerId)) actions.push({ kind: 'remove' });
  return actions;
}

/** "an admin", "a moderator", "a member". */
export function roleWithArticle(role: GroupRole): string {
  switch (role) {
    case 'admin':
      return 'an admin';
    case 'moderator':
      return 'a moderator';
    case 'member':
      return 'a member';
  }
}

export function memberActionLabel(action: MemberAction): string {
  switch (action.kind) {
    case 'profile':
      return 'View profile';
    case 'remove':
      return 'Remove from group';
    case 'leave':
      return 'Leave group';
    case 'set-role':
      return `Make ${roleWithArticle(action.role)}`;
    case 'step-down':
      return `Step down to ${roleLabel(action.role).toLowerCase()}`;
  }
}
