import type { Group, GroupMember, GroupRole, GroupViewer, Post } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { postViewer } from '../test/fixtures';
import {
  LOCKED_POST_COPY,
  LOCKED_POSTS_TITLE,
  audienceLine,
  canRemoveMember,
  discoverEmptyMessage,
  groupMenuActions,
  groupMeta,
  joinConfirmation,
  joinFailureTitle,
  leaveGroupMessage,
  lockedPostsMessage,
  memberActionLabel,
  memberActions,
  memberCountLabel,
  membershipAction,
  outsiderNotice,
  pendingRequestNote,
  postMenuActions,
  postingBlockedReason,
  postsAccess,
  postsNeedReload,
  privacyDescription,
  readsEveryGroup,
  removeMemberMessage,
} from './groups';

const NO_FLAGS: GroupViewer = {
  pendingRequest: false,
  canPost: false,
  canEdit: false,
  canArchive: false,
  canManageMembers: false,
  canChangeRoles: false,
  canJoin: false,
  canRequest: false,
  canLeave: false,
  isRequired: false,
};

const group = (viewer: Partial<GroupViewer> = {}, overrides: Partial<Group> = {}): Group => ({
  id: 'g-1',
  name: 'Design',
  privacy: 'closed',
  posting: 'members',
  isCompany: false,
  archivedAt: null,
  memberCount: 3,
  lastPostAt: null,
  viewerRole: null,
  viewerCanPost: viewer.canPost === true,
  description: '',
  createdAt: '',
  viewer: { ...NO_FLAGS, ...viewer },
  ...overrides,
});

const member = (id: string, role: GroupRole, isRequired: boolean | null = null): GroupMember => ({
  user: { id, displayName: `Person ${id}`, jobTitle: null, department: null, photo: null },
  role,
  joinedAt: '',
  isRequired,
});

describe('the group header', () => {
  it('offers the one membership action the server allows', () => {
    expect(membershipAction(group({ canJoin: true }))).toBe('join');
    expect(membershipAction(group({ canRequest: true }))).toBe('request');
    expect(membershipAction(group({ pendingRequest: true, canRequest: true }))).toBe('cancel-request');
    expect(membershipAction(group({ canLeave: true }))).toBeNull();
  });

  it('builds the More sheet from the flags alone', () => {
    expect(groupMenuActions(group(), true)).toEqual([]);
    expect(groupMenuActions(group({ canEdit: true, canArchive: true, canLeave: true }), true)).toEqual(['edit', 'archive', 'leave']);
    expect(groupMenuActions(group({ canArchive: true }, { archivedAt: '2026-12-31T00:00:00Z' }), true)).toEqual(['unarchive']);
  });

  it('offers org owners and admins Join on a closed group, even beside a request they made before', () => {
    // The server lets them join closed groups without asking: canJoin, never canRequest.
    const outside = group({ canJoin: true });
    const waiting = group({ canJoin: true, pendingRequest: true });
    expect(membershipAction(outside)).toBe('join');
    expect(membershipAction(waiting)).toBe('join');
    expect(groupMenuActions(waiting, true)).toEqual(['cancel-request']);
    expect(groupMenuActions(group({ pendingRequest: true }), true)).toEqual([]);
    expect(joinFailureTitle(outside)).toBe('You didn’t join');
    expect(joinFailureTitle(group({ canRequest: true }))).toBe('Your request wasn’t sent');
  });

  it('notes a pending request, saying whether there’s any need to wait', () => {
    expect(pendingRequestNote(group({ canRequest: true }))).toBeNull();
    expect(pendingRequestNote(group({ pendingRequest: true }))).toBe('You’ve asked to join. A group admin or moderator will answer your request.');
    expect(pendingRequestNote(group({ pendingRequest: true, canJoin: true }))).toBe('You’ve asked to join, but you needn’t wait: you can join now.');
  });
});

describe('reading the group’s posts', () => {
  it('needs the posts loaded again when the person’s role or permission to post changes', () => {
    const before = postsAccess(group({ canRequest: true, pendingRequest: true }));
    expect(postsAccess(group({ canLeave: true, canPost: true }, { viewerRole: 'member' }))).not.toBe(before);
    expect(postsAccess(group({ canLeave: true }, { viewerRole: 'member', posting: 'admins' }))).not.toBe(
      postsAccess(group({ canLeave: true, canPost: true }, { viewerRole: 'member' })),
    );
    expect(postsAccess(group({ canLeave: true, canPost: true }, { viewerRole: 'moderator' }))).not.toBe(
      postsAccess(group({ canLeave: true, canPost: true }, { viewerRole: 'member' })),
    );
  });

  it('reloads the posts for a change of access, unless the feed found out first', () => {
    const member = group({ canLeave: true, canPost: true }, { viewerRole: 'member' });
    const left = group({ canJoin: true });
    expect(postsNeedReload(null, member, false)).toBe(false);
    expect(postsNeedReload(postsAccess(member), member, false)).toBe(false);
    expect(postsNeedReload(postsAccess(member), left, false)).toBe(true);
    expect(postsNeedReload(postsAccess(member), left, true)).toBe(false);
  });

  it('says what it takes to read a closed group’s posts', () => {
    expect(lockedPostsMessage(group({ canJoin: true }))).toBe('Join to read and write posts here.');
    expect(lockedPostsMessage(group({ canJoin: true, pendingRequest: true }))).toBe('Join to read and write posts here.');
    expect(lockedPostsMessage(group({ pendingRequest: true }))).toBe('You’ll see them once your request to join is accepted.');
    expect(lockedPostsMessage(group({ canRequest: true }))).toBe('Ask to join to read and write posts here.');
    expect(lockedPostsMessage(group())).toBe('Members of this group can read its posts.');
  });

  it('stays the same when only the group’s details change', () => {
    const access = postsAccess(group({ canPost: true }, { viewerRole: 'member' }));
    expect(postsAccess(group({ canPost: true }, { viewerRole: 'member', name: 'Renamed', memberCount: 9 }))).toBe(access);
  });
});

describe('posting', () => {
  it('says why the person can’t post, only when the server says they can’t', () => {
    expect(postingBlockedReason(group({ canPost: true }))).toBeNull();
    expect(postingBlockedReason(group({}, { archivedAt: '2026-12-31T00:00:00Z' }))).toBe('This group is archived, so nobody can post in it.');
    expect(postingBlockedReason(group({}, { posting: 'admins' }))).toBe('Only admins and moderators can post in this group.');
    expect(postingBlockedReason(group())).toBe('You can’t post in this group.');
  });
});

describe('post actions', () => {
  const post = (flags: Partial<Post['viewer']>, pinned = false) => ({ viewer: postViewer(flags), pinned });

  const own = ['save', 'follow', 'mute'];

  it('follow the post’s viewer flags, after the person’s own settings', () => {
    expect(postMenuActions(post({ canEdit: false, canDelete: false, canPin: false }))).toEqual(own);
    expect(postMenuActions(post({ canEdit: true, canDelete: true, canPin: false }))).toEqual([...own, 'edit', 'delete']);
    expect(postMenuActions(post({ canEdit: false, canDelete: true, canPin: true }))).toEqual([...own, 'pin', 'delete']);
    expect(postMenuActions(post({ canEdit: false, canDelete: false, canPin: true }, true))).toEqual([...own, 'unpin']);
  });

  it('name the person’s own settings by what pressing them does', () => {
    expect(postMenuActions(post({ saved: true, following: true }))).toEqual(['unsave', 'unfollow', 'mute']);
    // While muted, only Unmute speaks for notifications: following would unmute it too.
    expect(postMenuActions(post({ muted: true }))).toEqual(['save', 'unmute']);
  });

  it('offer making it an announcement, before deleting, when the reader may publish it', () => {
    const theirs = post({ canEdit: true, canDelete: true, canPin: true });
    expect(postMenuActions(theirs, { mayAnnounce: true })).toEqual([...own, 'edit', 'pin', 'announce', 'delete']);
    expect(postMenuActions(theirs, { mayAnnounce: false })).toEqual([...own, 'edit', 'pin', 'delete']);
    expect(postMenuActions(post({}), { mayAnnounce: true })).toEqual([...own, 'announce']);
  });

  it('offer reporting it, before deleting, when the reader may report it', () => {
    const moderated = post({ canPin: true, canDelete: true });
    expect(postMenuActions(moderated, { mayReport: true })).toEqual([...own, 'pin', 'report', 'delete']);
    expect(postMenuActions(moderated, { mayReport: false })).toEqual([...own, 'pin', 'delete']);
    expect(postMenuActions(post({}), { mayReport: true })).toEqual([...own, 'report']);
  });
});

describe('removing members (the plan’s rules table)', () => {
  it('lets group admins remove anyone but themselves', () => {
    const admin = { isCompany: false, viewerRole: 'admin' as const };
    expect(canRemoveMember(admin, member('u-2', 'admin'), 'u-1')).toBe(true);
    expect(canRemoveMember(admin, member('u-2', 'moderator'), 'u-1')).toBe(true);
    expect(canRemoveMember(admin, member('u-1', 'admin'), 'u-1')).toBe(false);
  });

  it('lets moderators remove members only', () => {
    const moderator = { isCompany: false, viewerRole: 'moderator' as const };
    expect(canRemoveMember(moderator, member('u-2', 'member'), 'u-1')).toBe(true);
    expect(canRemoveMember(moderator, member('u-2', 'moderator'), 'u-1')).toBe(false);
    expect(canRemoveMember(moderator, member('u-2', 'admin'), 'u-1')).toBe(false);
  });

  it('never offers it for someone the organisation requires to be in the group', () => {
    const admin = { isCompany: false, viewerRole: 'admin' as const };
    expect(canRemoveMember(admin, member('u-2', 'member', true), 'u-1')).toBe(false);
    expect(canRemoveMember(admin, member('u-2', 'member', false), 'u-1')).toBe(true);
    expect(memberActions(group({ canChangeRoles: true }, { viewerRole: 'admin' }), member('u-2', 'member', true), 'u-1')).not.toContainEqual({
      kind: 'remove',
    });
  });

  it('never offers it to members, non-members, or in the company group', () => {
    expect(canRemoveMember({ isCompany: false, viewerRole: 'member' }, member('u-2', 'member'), 'u-1')).toBe(false);
    expect(canRemoveMember({ isCompany: false, viewerRole: null }, member('u-2', 'member'), 'u-1')).toBe(false);
    expect(canRemoveMember({ isCompany: true, viewerRole: 'admin' }, member('u-2', 'member'), 'u-1')).toBe(false);
  });
});

describe('member actions', () => {
  it('always include the profile, and role changes only when the server allows them', () => {
    expect(memberActions(group({}, { viewerRole: 'member' }), member('u-2', 'member'), 'u-1')).toEqual([{ kind: 'profile' }]);
    const actions = memberActions(group({ canChangeRoles: true }, { viewerRole: 'admin' }), member('u-2', 'moderator'), 'u-1');
    expect(actions.map(memberActionLabel)).toEqual(['View profile', 'Make an admin', 'Make a member', 'Remove from group']);
  });

  it('offer Leave, never Remove, on your own row, and let an admin step down', () => {
    const admin = memberActions(group({ canChangeRoles: true, canLeave: true }, { viewerRole: 'admin' }), member('u-1', 'admin'), 'u-1');
    expect(admin.map(memberActionLabel)).toEqual(['View profile', 'Step down to moderator', 'Step down to member', 'Leave group']);
    const moderator = memberActions(group({ canLeave: true }, { viewerRole: 'moderator' }), member('u-1', 'moderator'), 'u-1');
    expect(moderator).toEqual([{ kind: 'profile' }, { kind: 'leave' }]);
    expect(memberActions(group({ canLeave: false }, { viewerRole: 'member', isCompany: true }), member('u-1', 'member'), 'u-1')).toEqual([{ kind: 'profile' }]);
  });

  it('offer only the profile until the app knows who the person is, since any row could be theirs', () => {
    const admin = group({ canChangeRoles: true, canLeave: true }, { viewerRole: 'admin' });
    expect(memberActions(admin, member('u-2', 'member'), null)).toEqual([{ kind: 'profile' }]);
    expect(memberActions(admin, member('u-1', 'admin'), null)).toEqual([{ kind: 'profile' }]);
  });
});

describe('leaving the group', () => {
  it('is in the More sheet only once the app knows who the person is', () => {
    expect(groupMenuActions(group({ canLeave: true }), true)).toEqual(['leave']);
    expect(groupMenuActions(group({ canLeave: true }), false)).toEqual([]);
  });

  it('says what coming back takes, for the person leaving and for someone removed', () => {
    expect(leaveGroupMessage('open', 'member')).toBe('Its posts will leave your feed. You can join again at any time.');
    expect(leaveGroupMessage('closed', 'member')).toBe('Its posts will leave your feed. To come back, you’ll need to ask to join.');
    expect(leaveGroupMessage('closed', undefined)).toBe('Its posts will leave your feed. To come back, you’ll need to ask to join.');
    expect(leaveGroupMessage('secret', 'member')).toBe('Its posts will leave your feed, and you won’t be able to find it. To come back, someone will need to add you.');
    expect(leaveGroupMessage('secret', undefined)).toBe('Its posts will leave your feed, and you won’t be able to find it. To come back, someone will need to add you.');
    expect(removeMemberMessage('open')).toBe('They can join again at any time.');
    expect(removeMemberMessage('closed')).toBe('To come back, they’ll need to ask to join or be added again.');
    expect(removeMemberMessage('secret')).toBe('To come back, someone will need to add them again.');
  });
});

describe('owners and admins outside a group (Peacock)', () => {
  const outside = (privacy: Group['privacy'], viewer: Partial<GroupViewer> = { canJoin: true }, overrides: Partial<Group> = {}) =>
    group(viewer, { name: 'Board', privacy, ...overrides });

  it('counts the organisation’s owners and admins, not its members, as reading every group', () => {
    expect(readsEveryGroup('owner')).toBe(true);
    expect(readsEveryGroup('admin')).toBe(true);
    expect(readsEveryGroup('member')).toBe(false);
    expect(readsEveryGroup(undefined)).toBe(false);
  });

  it('tells them they’re reading a closed or secret group they’re not in, and that joining takes part', () => {
    expect(outsiderNotice(outside('secret'), 'admin', false)).toEqual({
      title: 'You’re not in Board',
      message: 'As an organisation owner or admin you can read it. Join to post, comment, react or vote. Its members will be told.',
      join: true,
    });
    expect(outsiderNotice(outside('closed'), 'owner', false)).toEqual({
      title: 'You’re not in Board',
      message: 'As an organisation owner or admin you can read it. Join to post, comment, react or vote.',
      join: true,
    });
  });

  it('knows them by Join on a closed or secret group before the app knows who they are', () => {
    // Only owners and admins may join a closed or secret group without asking (viewer.canJoin).
    expect(outsiderNotice(outside('secret'), undefined, false)?.join).toBe(true);
    expect(outsiderNotice(outside('secret', {}), undefined, false)).toBeNull();
  });

  it('offers no Join in an archived group, which nobody can join', () => {
    expect(outsiderNotice(outside('secret', {}, { archivedAt: '2026-12-31T00:00:00Z' }), 'admin', false)).toEqual({
      title: 'You’re not in Board',
      message: 'As an organisation owner or admin you can read it.',
      join: false,
    });
  });

  it('isn’t shown to members, in open groups, to people who aren’t owners or admins, or when the server refuses the posts', () => {
    expect(outsiderNotice(outside('secret', { canLeave: true }, { viewerRole: 'member' }), 'admin', false)).toBeNull();
    expect(outsiderNotice(outside('open'), 'admin', false)).toBeNull();
    expect(outsiderNotice(outside('closed', { canRequest: true }), 'member', false)).toBeNull();
    // A server from before Peacock refuses them a closed group's posts: the locked posts say why.
    expect(outsiderNotice(outside('closed'), 'admin', true)).toBeNull();
  });

  it('asks them to confirm joining a secret group, whose members are told, and nothing else', () => {
    expect(joinConfirmation(outside('secret'))).toEqual({
      title: 'Join Board?',
      message: 'Board is a secret group. Its members will be told you joined, and it’s recorded in the audit log.',
      confirm: 'Join',
    });
    expect(joinConfirmation(outside('closed'))).toBeNull();
    expect(joinConfirmation(outside('open'))).toBeNull();
    expect(joinConfirmation(outside('closed', { canRequest: true }))).toBeNull();
  });

  it('tells them, leaving, that they can still open the group and join again', () => {
    for (const orgRole of ['owner', 'admin'] as const) {
      expect(leaveGroupMessage('closed', orgRole)).toBe('Its posts will leave your feed. You can still open it and join again at any time.');
      expect(leaveGroupMessage('secret', orgRole)).toBe('Its posts will leave your feed. You can still open it and join again at any time.');
      expect(leaveGroupMessage('open', orgRole)).toBe('Its posts will leave your feed. You can join again at any time.');
    }
  });

  it('says Discover has run out of groups in words true for each reader', () => {
    expect(discoverEmptyMessage('owner')).toBe('You’re in every group.');
    expect(discoverEmptyMessage('admin')).toBe('You’re in every group.');
    expect(discoverEmptyMessage('member')).toBe('You’re in every open and closed group. Secret groups only appear once someone adds you.');
    expect(discoverEmptyMessage(undefined)).toBe('You’re in every open and closed group. Secret groups only appear once someone adds you.');
  });
});

describe('copy', () => {
  it('says who can see a post before it is written', () => {
    expect(audienceLine({ name: 'Everyone', privacy: 'open' })).toBe('Everyone in your organisation can see this post.');
    expect(audienceLine({ name: 'Design', privacy: 'closed' })).toBe(
      'Only members of ‘Design’ and your organisation’s owners and admins can see this post.',
    );
    expect(audienceLine({ name: 'Board', privacy: 'secret' })).toBe(
      'Only members of ‘Board’ and your organisation’s owners and admins can see this post or find the group.',
    );
  });

  it('says who can find each group and read its posts', () => {
    expect(privacyDescription('open')).toBe('Anyone in your organisation can find the group, join it and read its posts.');
    expect(privacyDescription('closed')).toBe(
      'Anyone can find the group and see who’s in it. Only members and your organisation’s owners and admins can read its posts, and people ask to join.',
    );
    expect(privacyDescription('secret')).toBe(
      'Only members and your organisation’s owners and admins can find the group and read its posts. People join when a group admin or moderator adds them.',
    );
  });

  it('says being a member is what reads a closed group’s posts, without promising nobody else does', () => {
    expect(LOCKED_POSTS_TITLE).toBe('You need to be a member to read these posts');
    expect(LOCKED_POST_COPY).toEqual({
      title: 'You need to be a member to read this post',
      description: 'Ask to join the group to read it.',
    });
  });

  it('describes a group in lists', () => {
    const now = Date.parse('2026-12-31T12:00:00Z');
    expect(groupMeta(group({}, { memberCount: 1 }), now)).toBe('Closed · 1 member');
    expect(groupMeta(group({}, { memberCount: 1200, lastPostAt: '2026-12-31T09:00:00Z' }), now)).toBe('Closed · 1,200 members · last post 3 hours ago');
    expect(groupMeta(group({}, { archivedAt: '2026-12-30T00:00:00Z', lastPostAt: '2026-12-29T00:00:00Z' }), now)).toBe('Closed · 3 members · archived');
    expect(memberCountLabel(0)).toBe('0 members');
  });
});
