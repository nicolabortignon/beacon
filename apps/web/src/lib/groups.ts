import type {
  AddMembersRequest,
  AddMembersResponse,
  ChangeRoleRequest,
  CreateGroupRequest,
  Group,
  GroupMember,
  GroupRef,
  GroupRole,
  GroupSummary,
  GroupUpdate,
  JoinGroupResponse,
  JoinRequestList,
  Page
} from '@beacon/core';
import {infiniteQueryOptions, type QueryClient, queryOptions} from '@tanstack/react-query';
import {apiFetch} from './http';

/** Groups and members asked for at a time. */
export const GROUPS_PAGE_SIZE = 25;

const segment = (value: string) => encodeURIComponent(value);

/**
 * Beacon's groups API (v0.0.3): groups, membership and join requests, typed from the shared
 * contract in @beacon/core.
 */
export const groupsApi = {
  /** Every group the caller is in (up to 500): the company group first, then by latest post. */
  mine: (signal?: AbortSignal) =>
    apiFetch<Page<GroupSummary>>('/groups', {query: {scope: 'mine'}, signal}),
  /** Open and closed groups the caller isn't in, by name. */
  discover: (
    {q, cursor, limit = GROUPS_PAGE_SIZE}: {q?: string; cursor?: string | null; limit?: number},
    signal?: AbortSignal
  ) =>
    apiFetch<Page<GroupSummary>>('/groups', {
      query: {scope: 'discover', q, cursor, limit},
      signal
    }),
  create: (body: CreateGroupRequest) => apiFetch<Group>('/groups', {method: 'POST', body}),
  get: (id: string, signal?: AbortSignal) => apiFetch<Group>(`/groups/${segment(id)}`, {signal}),
  update: (id: string, body: GroupUpdate) =>
    apiFetch<Group>(`/groups/${segment(id)}`, {method: 'PATCH', body}),
  archive: (id: string) => apiFetch<Group>(`/groups/${segment(id)}/archive`, {method: 'POST'}),
  unarchive: (id: string) =>
    apiFetch<Group>(`/groups/${segment(id)}/unarchive`, {method: 'POST'}),

  /** Joins an open group, or asks to join a closed one. */
  join: (id: string) =>
    apiFetch<JoinGroupResponse>(`/groups/${segment(id)}/join`, {method: 'POST'}),
  cancelJoinRequest: (id: string) =>
    apiFetch<void>(`/groups/${segment(id)}/join-request`, {method: 'DELETE'}),
  joinRequests: (id: string, signal?: AbortSignal) =>
    apiFetch<JoinRequestList>(`/groups/${segment(id)}/join-requests`, {signal}),
  approveRequest: (id: string, requestId: string) =>
    apiFetch<void>(`/groups/${segment(id)}/join-requests/${segment(requestId)}/approve`, {
      method: 'POST'
    }),
  declineRequest: (id: string, requestId: string) =>
    apiFetch<void>(`/groups/${segment(id)}/join-requests/${segment(requestId)}/decline`, {
      method: 'POST'
    }),

  members: (
    id: string,
    {q, cursor, limit = GROUPS_PAGE_SIZE}: {q?: string; cursor?: string | null; limit?: number},
    signal?: AbortSignal
  ) =>
    apiFetch<Page<GroupMember>>(`/groups/${segment(id)}/members`, {
      query: {q, cursor, limit},
      signal
    }),
  addMembers: (id: string, body: AddMembersRequest) =>
    apiFetch<AddMembersResponse>(`/groups/${segment(id)}/members`, {method: 'POST', body}),
  changeRole: (id: string, userId: string, body: ChangeRoleRequest) =>
    apiFetch<GroupMember>(`/groups/${segment(id)}/members/${segment(userId)}`, {
      method: 'PATCH',
      body
    }),
  /** Removes a member, or, with the caller's own ID, leaves the group. */
  removeMember: (id: string, userId: string) =>
    apiFetch<void>(`/groups/${segment(id)}/members/${segment(userId)}`, {method: 'DELETE'})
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
 * Whether to offer "Remove" on a member, from the caller's role in the group and the member's.
 * This is the one place the web app works out a permission itself (the plan's rules table: group
 * admins can remove anyone, moderators can remove members only); the server has the final say.
 * Nobody is removed from the company group, and people leave a group rather than remove
 * themselves.
 */
export function canRemoveMember({
  group,
  member,
  viewerId
}: {
  group: Pick<GroupSummary, 'isCompany' | 'viewerRole'>;
  member: Pick<GroupMember, 'role'> & {user: {id: string}};
  viewerId: string | undefined;
}): boolean {
  if (group.isCompany || member.user.id === viewerId) return false;
  if (group.viewerRole === 'admin') return true;
  return group.viewerRole === 'moderator' && member.role === 'member';
}

/** The short form of a group that posts carry. */
export function groupRefOf({id, name, privacy}: GroupRef): GroupRef {
  return {id, name, privacy};
}
