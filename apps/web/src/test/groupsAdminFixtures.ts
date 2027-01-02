import type {
  AdminGroup,
  AdminGroupViewer,
  ChangeGroupPrivacyRequest,
  GroupMember,
  GroupRole,
  User
} from '@beacon/core';
import {owner, summaryOf} from './fixtures';
import {json, type MockRoutes} from './mockApi';

/** A group as the admin console lists it: `number` tells groups apart. */
export function adminGroup(
  number: number,
  fields: Partial<Omit<AdminGroup, 'viewer'>> & {viewer?: Partial<AdminGroupViewer>} = {}
): AdminGroup {
  const {viewer, ...rest} = fields;
  return {
    id: `0190a5d2-0000-7000-c000-${String(number).padStart(12, '0')}`,
    name: `Group ${number}`,
    privacy: 'open',
    isCompany: false,
    isSample: false,
    isHidden: false,
    archivedAt: null,
    deletedAt: null,
    deletedBy: null,
    createdAt: '2026-12-01T09:00:00Z',
    memberCount: 12,
    adminCount: 1,
    lastPostAt: null,
    viewerRole: null,
    ...rest,
    viewer: {
      canAppointAdmin: true,
      canArchive: true,
      privacyOptions: ['closed', 'secret'],
      canDelete: true,
      canRestore: false,
      ...viewer
    }
  };
}

/** A secret group the reader isn't in, as the console lists it. */
export function hiddenGroup(number: number, fields: Partial<AdminGroup> = {}): AdminGroup {
  return adminGroup(number, {
    name: null,
    privacy: 'secret',
    isHidden: true,
    createdAt: '2027-01-03T09:00:00Z',
    memberCount: null,
    adminCount: 0,
    viewer: {
      canAppointAdmin: true,
      canArchive: false,
      privacyOptions: [],
      canDelete: false,
      canRestore: false
    },
    ...fields
  });
}

/** `user` in a group as `role`, as `GET /groups/{id}/members` lists them. */
export function memberOf(user: User, role: GroupRole = 'member'): GroupMember {
  return {user: summaryOf(user), role, joinedAt: '2026-12-02T09:00:00Z'};
}

/** A group `owner` deleted, as the console lists it under Deleted: it can only be restored. */
export function deletedGroup(
  number: number,
  fields: Partial<Omit<AdminGroup, 'viewer'>> & {viewer?: Partial<AdminGroupViewer>} = {}
): AdminGroup {
  return adminGroup(number, {
    deletedAt: '2027-01-02T10:15:00Z',
    deletedBy: summaryOf(owner),
    ...fields,
    viewer: {
      canAppointAdmin: false,
      canArchive: false,
      privacyOptions: [],
      canDelete: false,
      canRestore: true,
      ...fields.viewer
    }
  });
}

/**
 * A server holding `groups`, as `GET /admin/groups` lists them (filtered by `privacy`, `state`,
 * `needsAdmin` and `q`, by name with hidden groups last, `limit` at a time; deleted groups only
 * with `state=deleted`), with `members` of each group by ID, and changing them as the console's
 * endpoints would.
 */
export function groupsAdminRoutes(
  start: AdminGroup[],
  members: Record<string, GroupMember[]> = {}
): {routes: MockRoutes; groups: () => AdminGroup[]} {
  let groups = [...start];
  const update = (id: string, change: Partial<AdminGroup>) => {
    groups = groups.map(group => (group.id === id ? {...group, ...change} : group));
    return groups.find(group => group.id === id);
  };
  const sortKey = (group: AdminGroup) => `${group.isHidden ? 1 : 0}${group.name?.toLowerCase() ?? ''}`;
  const routes: MockRoutes = {
    'GET /api/v1/admin/groups': ({url}) => {
      const privacy = url.searchParams.get('privacy');
      const state = url.searchParams.get('state');
      const needsAdmin = url.searchParams.get('needsAdmin');
      const q = url.searchParams.get('q')?.toLowerCase();
      const limit = Number(url.searchParams.get('limit') ?? 50);
      const from = Number(url.searchParams.get('cursor') ?? 0);
      const matching = groups
        .filter(group => !privacy || group.privacy === privacy)
        .filter(group =>
          state === 'deleted'
            ? group.deletedAt !== null
            : group.deletedAt === null &&
              (!state || (state === 'archived') === (group.archivedAt !== null))
        )
        .filter(group => needsAdmin === null || (needsAdmin === 'true') === (group.adminCount === 0))
        .filter(group => !q || (group.name?.toLowerCase().includes(q) ?? false))
        .sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
      return json({
        items: matching.slice(from, from + limit),
        nextCursor: from + limit < matching.length ? String(from + limit) : null,
        withoutAdmin: groups.filter(group => group.adminCount === 0 && !group.deletedAt).length
      });
    },
    'GET /api/v1/groups/:id/members': ({params, url}) => {
      const q = url.searchParams.get('q')?.toLowerCase();
      const items = (members[params.id!] ?? []).filter(
        member => !q || member.user.displayName.toLowerCase().includes(q)
      );
      return json({items, nextCursor: null});
    },
    'POST /api/v1/admin/groups/:id/admins': ({params}) => {
      const group = groups.find(candidate => candidate.id === params.id)!;
      return json(
        update(params.id!, {
          adminCount: group.adminCount + 1,
          viewer: {...group.viewer, canAppointAdmin: !group.isHidden}
        })
      );
    },
    'PUT /api/v1/admin/groups/:id/privacy': ({params, body}) =>
      json(update(params.id!, {privacy: (body as ChangeGroupPrivacyRequest).privacy})),
    'POST /api/v1/groups/:id/archive': ({params}) =>
      json(update(params.id!, {archivedAt: '2027-01-02T12:00:00Z'})),
    'POST /api/v1/groups/:id/unarchive': ({params}) => json(update(params.id!, {archivedAt: null})),
    'POST /api/v1/admin/groups/:id/delete': ({params}) => {
      const group = groups.find(candidate => candidate.id === params.id)!;
      return json(
        update(params.id!, {
          deletedAt: '2027-01-02T12:00:00Z',
          deletedBy: group.isHidden ? null : summaryOf(owner),
          viewer: {
            canAppointAdmin: false,
            canArchive: false,
            privacyOptions: [],
            canDelete: false,
            canRestore: true
          }
        })
      );
    },
    'POST /api/v1/admin/groups/:id/restore': ({params}) =>
      json(
        update(params.id!, {
          deletedAt: null,
          deletedBy: null,
          viewer: {
            canAppointAdmin: true,
            canArchive: true,
            privacyOptions: ['closed', 'secret'],
            canDelete: true,
            canRestore: false
          }
        })
      )
  };
  return {routes, groups: () => groups};
}
