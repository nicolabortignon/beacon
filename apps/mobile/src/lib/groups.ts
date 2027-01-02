// What groups, posts and members show and offer, without React. Actions come from the server's
// `viewer` flags and are never worked out again here; the one exception is "Remove from group",
// which the plan has clients decide from roles (its rules table), with the server having the final
// say. Leaving and removing also need to know which member is the person, and the message before
// leaving, the note for owners and admins reading a group they're not in, and Discover's last words
// their organisation role. Copy is British English. Pure, so it can be unit-tested in Node.

import type { Group, GroupMember, GroupPosting, GroupPrivacy, GroupRef, GroupRole, GroupSummary, OrgRole, Post } from '@beacon/core';
import type { PostSettingsAction } from './postSettings';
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

/**
 * Who can find the group and read its posts. The organisation's owners and admins read closed and
 * secret groups without joining (Peacock), and the words say so.
 */
export function privacyDescription(privacy: GroupPrivacy): string {
  switch (privacy) {
    case 'open':
      return 'Anyone in your organisation can find the group, join it and read its posts.';
    case 'closed':
      return 'Anyone can find the group and see who’s in it. Only members and your organisation’s owners and admins can read its posts, and people ask to join.';
    case 'secret':
      return 'Only members and your organisation’s owners and admins can find the group and read its posts. People join when a group admin or moderator adds them.';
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
      return `Only members of ‘${group.name}’ and your organisation’s owners and admins can see this post.`;
    case 'secret':
      return `Only members of ‘${group.name}’ and your organisation’s owners and admins can see this post or find the group.`;
  }
}

/**
 * Whether someone with `orgRole` reads every group, closed and secret ones included, without joining
 * (Peacock): the organisation's owners and admins, as the server's `policy::reads_every_group` says.
 * Taking part (posting, commenting, reacting, voting) still needs joining. Unknown (before the app
 * knows who the person is) reads as no.
 */
export function readsEveryGroup(orgRole: OrgRole | undefined): boolean {
  return orgRole === 'owner' || orgRole === 'admin';
}

// The group header

export type MembershipAction = 'join' | 'request' | 'cancel-request';

/**
 * The one membership button in a group's header, from the viewer flags. Join comes first:
 * organisation owners and admins may join a closed group even while a request of theirs is
 * pending (joining closes it), and can withdraw that request from the More sheet instead.
 */
export function membershipAction(group: Pick<Group, 'viewer'>): MembershipAction | null {
  if (group.viewer.canJoin) return 'join';
  if (group.viewer.pendingRequest) return 'cancel-request';
  if (group.viewer.canRequest) return 'request';
  return null;
}

/** The line under the group's name about the person's pending request; null without one. */
export function pendingRequestNote(group: Pick<Group, 'viewer'>): string | null {
  if (!group.viewer.pendingRequest) return null;
  return group.viewer.canJoin
    ? 'You’ve asked to join, but you needn’t wait: you can join now.'
    : 'You’ve asked to join. A group admin or moderator will answer your request.';
}

/** The note above a group's posts for an owner or admin reading it without being in it. */
export interface OutsiderNotice {
  readonly title: string;
  readonly message: string;
  /** Whether the note offers Join group (the server allows it: not in an archived group). */
  readonly join: boolean;
}

/**
 * The note for an organisation owner or admin reading a closed or secret group they're not in
 * (Peacock): they can read it, and joining is what lets them take part. Known by their organisation
 * role or, before the app knows who they are, by Join on a closed or secret group, which only owners
 * and admins are offered. None while the server refuses the group's posts (`postsRefused`, a server
 * from before Peacock): the refused posts say what to do instead.
 */
export function outsiderNotice(group: Pick<Group, 'name' | 'privacy' | 'viewerRole' | 'viewer'>, orgRole: OrgRole | undefined, postsRefused: boolean): OutsiderNotice | null {
  if (group.viewerRole !== null || group.privacy === 'open' || postsRefused) return null;
  const join = group.viewer.canJoin;
  if (!join && !readsEveryGroup(orgRole)) return null;
  const message = ['As an organisation owner or admin you can read it.'];
  if (join) message.push('Join to post, comment, react or vote.');
  if (join && group.privacy === 'secret') message.push('Its members will be told.');
  return { title: `You’re not in ${group.name}`, message: message.join(' '), join };
}

/**
 * Confirming Join group in a secret group, which only owners and admins can join themselves: its
 * members are told, and the audit log records it. Null for every other join, which goes straight
 * ahead (a closed group's members aren't told, as Kochab decided).
 */
export function joinConfirmation(group: Pick<Group, 'name' | 'privacy' | 'viewer'>): { readonly title: string; readonly message: string; readonly confirm: string } | null {
  if (group.privacy !== 'secret' || membershipAction(group) !== 'join') return null;
  return {
    title: `Join ${group.name}?`,
    message: `${group.name} is a secret group. Its members will be told you joined, and it’s recorded in the audit log.`,
    confirm: 'Join',
  };
}

/** What didn't happen when the header's Join group or Ask to join fails, starting its toast (as on the web). */
export function joinFailureTitle(group: Pick<Group, 'viewer'>): string {
  return membershipAction(group) === 'join' ? 'You didn’t join' : 'Your request wasn’t sent';
}

/**
 * The group screen's heading when the server refuses a closed group's posts to the person, over
 * `lockedPostsMessage`. It says what the person needs, not that only members read them: the
 * organisation's owners and admins do too (Peacock).
 */
export const LOCKED_POSTS_TITLE = 'You need to be a member to read these posts';

/** The post screen's state when the server refuses the post: it's in a closed group the person isn't in. */
export const LOCKED_POST_COPY = {
  title: 'You need to be a member to read this post',
  description: 'Ask to join the group to read it.',
} as const;

/** What would show a closed group's posts, when the server refuses them to the person. */
export function lockedPostsMessage(group: Pick<Group, 'viewer'>): string {
  if (group.viewer.canJoin) return 'Join to read and write posts here.';
  if (group.viewer.pendingRequest) return 'You’ll see them once your request to join is accepted.';
  if (group.viewer.canRequest) return 'Ask to join to read and write posts here.';
  return 'Members of this group can read its posts.';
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

export type GroupMenuAction = 'cancel-request' | 'edit' | 'archive' | 'unarchive' | 'leave';

/**
 * The group's "More" sheet, from the viewer flags. A pending request is cancelled here when the
 * header's button is Join group instead. Leaving removes the person by their ID, so it waits until
 * the app knows who they are (after a cold start offline, it may not yet).
 */
export function groupMenuActions(group: Pick<Group, 'viewer' | 'archivedAt'>, viewerKnown: boolean): GroupMenuAction[] {
  const actions: GroupMenuAction[] = [];
  if (group.viewer.pendingRequest && membershipAction(group) !== 'cancel-request') actions.push('cancel-request');
  if (group.viewer.canEdit) actions.push('edit');
  if (group.viewer.canArchive) actions.push(group.archivedAt === null ? 'archive' : 'unarchive');
  if (group.viewer.canLeave && viewerKnown) actions.push('leave');
  return actions;
}

/**
 * Confirming "Leave group": what coming back takes for someone with `orgRole`. Organisation owners
 * and admins keep reading closed and secret groups after leaving, and join them without asking
 * (Peacock); the viewer flags can't say so, since they describe the person as a member.
 */
export function leaveGroupMessage(privacy: GroupPrivacy, orgRole: OrgRole | undefined): string {
  if (privacy === 'open') return 'Its posts will leave your feed. You can join again at any time.';
  if (readsEveryGroup(orgRole)) return 'Its posts will leave your feed. You can still open it and join again at any time.';
  return privacy === 'closed'
    ? 'Its posts will leave your feed. To come back, you’ll need to ask to join.'
    : 'Its posts will leave your feed, and you won’t be able to find it. To come back, someone will need to add you.';
}

/**
 * Under "No more groups to join", when Discover has nothing left: owners and admins find secret
 * groups there too (Peacock); everyone else only once someone adds them.
 */
export function discoverEmptyMessage(orgRole: OrgRole | undefined): string {
  return readsEveryGroup(orgRole) ? 'You’re in every group.' : 'You’re in every open and closed group. Secret groups only appear once someone adds you.';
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

export type PostMenuAction = PostSettingsAction | 'edit' | 'pin' | 'unpin' | 'announce' | 'report' | 'delete';

/**
 * A post's "More" sheet, from its viewer flags: first the person's own settings, which everyone who
 * can read the post has (save, follow, mute, or their opposites; while it's muted only Unmute speaks
 * for notifications, since following would unmute it too), then what they may manage, with "Make an
 * announcement…" when the reader may publish it (`mayPublishAnnouncement`, in announcements.ts),
 * before Delete as on the web, and Report on others' posts (`mayReport`, in reports.ts) just before
 * Delete, which stays last.
 */
export function postMenuActions(
  post: Pick<Post, 'viewer' | 'pinned'>,
  { mayAnnounce = false, mayReport = false }: { readonly mayAnnounce?: boolean; readonly mayReport?: boolean } = {},
): PostMenuAction[] {
  const { saved, following, muted } = post.viewer;
  const actions: PostMenuAction[] = [saved ? 'unsave' : 'save'];
  if (!muted) actions.push(following ? 'unfollow' : 'follow');
  actions.push(muted ? 'unmute' : 'mute');
  if (post.viewer.canEdit) actions.push('edit');
  if (post.viewer.canPin) actions.push(post.pinned ? 'unpin' : 'pin');
  if (mayAnnounce) actions.push('announce');
  if (mayReport) actions.push('report');
  if (post.viewer.canDelete) actions.push('delete');
  return actions;
}

// Members

/**
 * Whether to offer "Remove from group", following the plan's rules table: group admins can remove
 * anyone, moderators can remove members only. Nobody is removed from the company group, nor anyone
 * the organisation requires to be in the group (`isRequired`), and people leave rather than remove
 * themselves.
 */
export function canRemoveMember(group: Pick<GroupSummary, 'isCompany' | 'viewerRole'>, member: GroupMember, viewerId: string | null): boolean {
  if (group.isCompany || member.user.id === viewerId || member.isRequired === true) return false;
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
 * any row could be theirs, so only the profile is offered.
 */
export function memberActions(group: Group, member: GroupMember, viewerId: string | null): MemberAction[] {
  const actions: MemberAction[] = [{ kind: 'profile' }];
  if (viewerId === null) return actions;
  const own = member.user.id === viewerId;
  if (group.viewer.canChangeRoles) {
    for (const role of ROLE_ORDER) if (role !== member.role) actions.push(own ? { kind: 'step-down', role } : { kind: 'set-role', role });
  }
  if (own) {
    if (group.viewer.canLeave) actions.push({ kind: 'leave' });
  } else if (canRemoveMember(group, member, viewerId)) actions.push({ kind: 'remove' });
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
