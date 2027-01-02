import type {components} from '@beacon/api';
import type {Group, GroupMember, GroupRef, GroupRole, GroupSummary} from '@beacon/core';
import {infiniteQueryOptions, type QueryClient, queryOptions} from '@tanstack/react-query';
import {api, contractData} from './api';

type Schemas = components['schemas'];

/** Groups and members asked for at a time. */
export const GROUPS_PAGE_SIZE = 25;

/**
 * Beacon's groups API (v0.0.3): groups, membership and join requests. Every call is typed from the
 * server's OpenAPI contract (@beacon/api): its path, method, parameters, body and answer. Writes
 * carry the CSRF header (see lib/api.ts).
 */
export const groupsApi = {
  /** Every group the caller is in (up to 500): the company group first, then by latest post. */
  mine: (signal?: AbortSignal) =>
    contractData(api.GET('/api/v1/groups', {params: {query: {scope: 'mine'}}, signal})),
  /** Open and closed groups the caller isn't in, by name. */
  discover: (
    {q, cursor, limit = GROUPS_PAGE_SIZE}: {q?: string; cursor?: string | null; limit?: number},
    signal?: AbortSignal
  ) =>
    contractData(
      api.GET('/api/v1/groups', {
        params: {
          query: {scope: 'discover', q: q || undefined, cursor: cursor || undefined, limit}
        },
        signal
      })
    ),
  create: (body: Schemas['CreateGroupRequest']) =>
    contractData(api.POST('/api/v1/groups', {body})),
  get: (id: string, signal?: AbortSignal) =>
    contractData(api.GET('/api/v1/groups/{id}', {params: {path: {id}}, signal})),
  update: (id: string, body: Schemas['GroupUpdate']) =>
    contractData(api.PATCH('/api/v1/groups/{id}', {params: {path: {id}}, body})),
  archive: (id: string) =>
    contractData(api.POST('/api/v1/groups/{id}/archive', {params: {path: {id}}})),
  unarchive: (id: string) =>
    contractData(api.POST('/api/v1/groups/{id}/unarchive', {params: {path: {id}}})),

  /** Joins an open group, or asks to join a closed one. */
  join: (id: string) => contractData(api.POST('/api/v1/groups/{id}/join', {params: {path: {id}}})),
  cancelJoinRequest: (id: string) =>
    contractData(api.DELETE('/api/v1/groups/{id}/join-request', {params: {path: {id}}})),
  joinRequests: (id: string, signal?: AbortSignal) =>
    contractData(api.GET('/api/v1/groups/{id}/join-requests', {params: {path: {id}}, signal})),
  approveRequest: (id: string, requestId: string) =>
    contractData(
      api.POST('/api/v1/groups/{id}/join-requests/{requestId}/approve', {
        params: {path: {id, requestId}}
      })
    ),
  declineRequest: (id: string, requestId: string) =>
    contractData(
      api.POST('/api/v1/groups/{id}/join-requests/{requestId}/decline', {
        params: {path: {id, requestId}}
      })
    ),

  members: (
    id: string,
    {q, cursor, limit = GROUPS_PAGE_SIZE}: {q?: string; cursor?: string | null; limit?: number},
    signal?: AbortSignal
  ) =>
    contractData(
      api.GET('/api/v1/groups/{id}/members', {
        params: {path: {id}, query: {q: q || undefined, cursor: cursor || undefined, limit}},
        signal
      })
    ),
  addMembers: (id: string, body: Schemas['AddMembersRequest']) =>
    contractData(api.POST('/api/v1/groups/{id}/members', {params: {path: {id}}, body})),
  changeRole: (id: string, userId: string, body: Schemas['ChangeRoleRequest']) =>
    contractData(
      api.PATCH('/api/v1/groups/{id}/members/{userId}', {params: {path: {id, userId}}, body})
    ),
  /** Removes a member, or, with the caller's own ID, leaves the group. */
  removeMember: (id: string, userId: string) =>
    contractData(
      api.DELETE('/api/v1/groups/{id}/members/{userId}', {params: {path: {id, userId}}})
    )
};

export const groupKeys = {
  all: ['groups'] as const,
  mine: ['groups', 'mine'] as const,
  discover: (q: string) => ['groups', 'discover', q] as const,
  detail: (id: string) => ['groups', 'detail', id] as const,
  members: (id: string) => ['groups', 'members', id] as const,
  requests: (id: string) => ['groups', 'requests', id] as const
};

export const myGroupsQuery = queryOptions({
  queryKey: groupKeys.mine,
  queryFn: ({signal}) => groupsApi.mine(signal),
  staleTime: 60_000
});

export function discoverGroupsQuery(q: string) {
  return infiniteQueryOptions({
    queryKey: groupKeys.discover(q),
    queryFn: ({pageParam, signal}) =>
      groupsApi.discover({q: q || undefined, cursor: pageParam}, signal),
    initialPageParam: null as string | null,
    getNextPageParam: page => page.nextCursor
  });
}

export function groupQuery(id: string) {
  return queryOptions({
    queryKey: groupKeys.detail(id),
    queryFn: ({signal}) => groupsApi.get(id, signal),
    staleTime: 60_000
  });
}

export function membersQuery(id: string, q: string) {
  return infiniteQueryOptions({
    queryKey: [...groupKeys.members(id), q],
    queryFn: ({pageParam, signal}) =>
      groupsApi.members(id, {q: q || undefined, cursor: pageParam}, signal),
    initialPageParam: null as string | null,
    getNextPageParam: page => page.nextCursor
  });
}

export function joinRequestsQuery(id: string) {
  return queryOptions({
    queryKey: groupKeys.requests(id),
    queryFn: ({signal}) => groupsApi.joinRequests(id, signal)
  });
}

/**
 * Stores a group the server just returned, and marks the lists it appears in as out of date:
 * membership, roles and names all show there.
 */
export function storeGroup(queryClient: QueryClient, group: Group): void {
  queryClient.setQueryData(groupKeys.detail(group.id), group);
  void queryClient.invalidateQueries({queryKey: groupKeys.mine});
  void queryClient.invalidateQueries({queryKey: ['groups', 'discover']});
}

export const GROUP_ROLE_LABELS: Record<GroupRole, string> = {
  admin: 'Admin',
  moderator: 'Moderator',
  member: 'Member'
};

/**
 * "Remove" on a member, from the caller's role in the group and the member's: `available`,
 * `required` (they may remove such members, but the organisation requires this one to be in the
 * group, so it's offered as unavailable, with why), or `none`. This is the one place the web app
 * works out a permission itself (the plan's rules table: group admins can remove anyone,
 * moderators can remove members only); the server has the final say. Nobody is removed from the
 * company group, and people leave a group rather than remove themselves.
 */
export function memberRemoval({
  group,
  member,
  viewerId
}: {
  group: Pick<GroupSummary, 'isCompany' | 'viewerRole'>;
  member: Pick<GroupMember, 'role'> & Partial<Pick<GroupMember, 'isRequired'>> & {user: {id: string}};
  viewerId: string | undefined;
}): 'available' | 'required' | 'none' {
  if (group.isCompany || member.user.id === viewerId) return 'none';
  const byRole =
    group.viewerRole === 'admin' || (group.viewerRole === 'moderator' && member.role === 'member');
  if (!byRole) return 'none';
  return member.isRequired === true ? 'required' : 'available';
}

/** Whether to offer "Remove" on a member (`memberRemoval`): never for someone required. */
export function canRemoveMember(options: Parameters<typeof memberRemoval>[0]): boolean {
  return memberRemoval(options) === 'available';
}

/** The short form of a group that posts carry. */
export function groupRefOf({id, name, privacy}: GroupRef): GroupRef {
  return {id, name, privacy};
}
