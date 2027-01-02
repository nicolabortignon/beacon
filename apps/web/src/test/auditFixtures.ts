import type {AuditEntry} from '@beacon/core';
import {admin, member, owner, summaryOf} from './fixtures';

// Audit entries at Northwind, newest first.

export const DESIGN_GROUP_ID = '0190a5d2-0000-7000-b000-000000000010';
export const BOARD_GROUP_ID = '0190a5d2-0000-7000-b000-000000000011';
export const REMOVED_POST_ID = '0190a5d2-0000-7000-b000-000000000020';
export const PINNED_POST_ID = '0190a5d2-0000-7000-b000-000000000021';

function entryId(n: number): string {
  return `0190a5d2-0000-7000-c000-${String(n).padStart(12, '0')}`;
}

/** An admin added Theo to the Design Guild. */
export const memberAdded: AuditEntry = {
  id: entryId(1),
  createdAt: '2027-01-05T10:04:33Z',
  actor: summaryOf(admin),
  action: 'group.member_added',
  targetType: 'group',
  targetId: DESIGN_GROUP_ID,
  targetLabel: 'Design Guild',
  targetDeleted: false,
  ip: '203.0.113.10',
  details: {userId: member.id, role: 'member'}
};

/** The owner removed someone else's post. */
export const postRemoved: AuditEntry = {
  id: entryId(2),
  createdAt: '2027-01-04T16:20:00Z',
  actor: summaryOf(owner),
  action: 'post.removed',
  targetType: 'post',
  targetId: REMOVED_POST_ID,
  targetLabel: null,
  targetDeleted: false,
  ip: '203.0.113.11',
  details: {groupId: DESIGN_GROUP_ID, authorId: member.id}
};

/** The owner pinned a post. */
export const postPinned: AuditEntry = {
  id: entryId(3),
  createdAt: '2027-01-03T09:00:00Z',
  actor: summaryOf(owner),
  action: 'post.pinned',
  targetType: 'post',
  targetId: PINNED_POST_ID,
  targetLabel: null,
  targetDeleted: false,
  ip: null,
  details: {groupId: DESIGN_GROUP_ID}
};

/** An admin invited someone. */
export const inviteCreated: AuditEntry = {
  id: entryId(4),
  createdAt: '2027-01-02T12:00:00Z',
  actor: summaryOf(admin),
  action: 'invite.created',
  targetType: 'invite',
  targetId: entryId(900),
  targetLabel: 'sam@northwind.example',
  targetDeleted: false,
  ip: '203.0.113.10',
  details: {email: 'sam@northwind.example', orgRole: 'member'}
};

/** Beacon created the company group itself, in a migration. */
export const systemEntry: AuditEntry = {
  id: entryId(5),
  createdAt: '2026-12-31T08:00:00Z',
  actor: null,
  action: 'group.created',
  targetType: 'group',
  targetId: entryId(901),
  targetLabel: 'Everyone',
  targetDeleted: false,
  ip: null,
  details: {name: 'Everyone', isCompany: true, migration: '0004_groups_posts'}
};

/**
 * The owner joined the secret group Board with their admin rights (Peacock): named, as every group
 * is to owners and admins, with its privacy.
 */
export const secretGroupJoined: AuditEntry = {
  id: entryId(6),
  createdAt: '2026-12-30T08:00:00Z',
  actor: summaryOf(owner),
  action: 'group.joined_as_org_admin',
  targetType: 'group',
  targetId: BOARD_GROUP_ID,
  targetLabel: 'Board',
  targetDeleted: false,
  ip: '203.0.113.10',
  details: {orgRole: 'owner', role: 'member', requestId: null, privacy: 'secret'}
};

/** The owner published an announcement. */
export const announcementPublished: AuditEntry = {
  id: entryId(7),
  createdAt: '2026-12-29T08:00:00Z',
  actor: summaryOf(owner),
  action: 'announcement.published',
  targetType: 'announcement',
  targetId: entryId(903),
  targetLabel: 'Office move',
  targetDeleted: false,
  ip: '203.0.113.10',
  details: {postId: PINNED_POST_ID, requiresAcknowledgement: true}
};

export const someEntries: AuditEntry[] = [
  memberAdded,
  postRemoved,
  postPinned,
  inviteCreated,
  systemEntry,
  secretGroupJoined,
  announcementPublished
];

/** `count` profile updates, newest first, numbered from `first`. */
export function profileUpdates(count: number, first = 100): AuditEntry[] {
  return Array.from({length: count}, (_, index) => {
    const n = first + index;
    return {
      id: entryId(n),
      createdAt: new Date(Date.UTC(2026, 11, 1) - n * 60_000).toISOString(),
      actor: summaryOf(member),
      action: 'user.updated',
      targetType: 'user',
      targetId: member.id,
      targetLabel: `Update ${n}`,
      targetDeleted: false,
      ip: '203.0.113.12',
      details: {fields: ['jobTitle']}
    } satisfies AuditEntry;
  });
}
