// Typed calls for the groups, posts and feeds endpoints of the v0.0.3 contract
// (docs/plans/2026-12-31-v0.0.3-groups-posts.md). As in accountsApi.ts, every answer is parsed
// before screens see it, so a malformed answer becomes an `invalid-response` error, not a crash.
//
// What the person may do always comes from the server's `viewer` flags. A flag the server leaves
// out reads as false, and a role, privacy or posting mode from a newer server reads as the most
// restrictive one, so the app never offers more than the server allows or claims a wider audience.

import {
  IDEMPOTENCY_KEY_HEADER,
  type AddMembersResponse,
  type CreateGroupRequest,
  type FeedPage,
  type Group,
  type GroupMember,
  type GroupPosting,
  type GroupPostsPage,
  type GroupPrivacy,
  type GroupRef,
  type GroupRole,
  type GroupSummary,
  type GroupUpdate,
  type GroupViewer,
  type HashtagCount,
  type HashtagList,
  type HashtagPostsPage,
  type JoinGroupResponse,
  type JoinRequest,
  type JoinRequestList,
  type Page,
  type Post,
  type PostViewer,
} from '@beacon/core';
import { parseUserSummary } from './accountsApi';
import { isRecord, type ApiClient, type ApiResult } from './api';
import { nullableText, parseList } from './parsing';

/** Posts per feed page: the server's default (it allows up to 50). */
export const FEED_PAGE_SIZE = 20;
/** Rows per page of Discover and member lists, which are short rows. */
export const LIST_PAGE_SIZE = 30;
/** Hashtag suggestions in the composer (the server allows up to 20). */
export const HASHTAG_SUGGESTIONS = 10;

export interface PageQuery {
  readonly cursor?: string | null;
  readonly limit?: number;
}

export interface SearchPageQuery extends PageQuery {
  readonly q?: string;
}

const id = (value: string) => encodeURIComponent(value);

// Groups

/** `GET /groups?scope=mine`: all of the person's groups (up to 500), the company group first. */
export function listMyGroups(api: ApiClient, signal?: AbortSignal): Promise<ApiResult<Page<GroupSummary>>> {
  return api.request('GET', '/groups', { query: { scope: 'mine' }, signal, parse: pageOf(parseGroupSummary) });
}

export interface GroupsToPostIn {
  readonly items: readonly GroupSummary[];
  /** False when the server didn't send `viewerCanPost` with every group (older servers don't). */
  readonly canPostKnown: boolean;
}

/** `GET /groups?scope=mine` for the composer's group picker, which needs to know whether `viewerCanPost` can be trusted. */
export function listGroupsToPostIn(api: ApiClient, signal?: AbortSignal): Promise<ApiResult<GroupsToPostIn>> {
  return api.request('GET', '/groups', {
    query: { scope: 'mine' },
    signal,
    parse: (data) => {
      const page = pageOf(parseGroupSummary)(data);
      if (page === undefined || !isRecord(data) || !Array.isArray(data.items)) return undefined;
      const canPostKnown = data.items.every((item) => isRecord(item) && typeof item.viewerCanPost === 'boolean');
      return { items: page.items, canPostKnown };
    },
  });
}

/** `GET /groups?scope=discover`: open and closed groups the person isn't in, by name. */
export function discoverGroups(api: ApiClient, query: SearchPageQuery, signal?: AbortSignal): Promise<ApiResult<Page<GroupSummary>>> {
  return api.request('GET', '/groups', {
    query: { scope: 'discover', q: query.q?.trim(), cursor: query.cursor, limit: query.limit ?? LIST_PAGE_SIZE },
    signal,
    parse: pageOf(parseGroupSummary),
  });
}

/** `POST /groups`: the creator becomes the group's admin. */
export function createGroup(api: ApiClient, request: CreateGroupRequest): Promise<ApiResult<Group>> {
  return api.request('POST', '/groups', { body: request, parse: parseGroup });
}

export function getGroup(api: ApiClient, groupId: string, signal?: AbortSignal): Promise<ApiResult<Group>> {
  return api.request('GET', `/groups/${id(groupId)}`, { signal, parse: parseGroup });
}

/** `PATCH /groups/{id}` with only the fields that changed. */
export function updateGroup(api: ApiClient, groupId: string, update: GroupUpdate): Promise<ApiResult<Group>> {
  return api.request('PATCH', `/groups/${id(groupId)}`, { body: update, parse: parseGroup });
}

export function archiveGroup(api: ApiClient, groupId: string): Promise<ApiResult<Group>> {
  return api.request('POST', `/groups/${id(groupId)}/archive`, { parse: parseGroup });
}

export function unarchiveGroup(api: ApiClient, groupId: string): Promise<ApiResult<Group>> {
  return api.request('POST', `/groups/${id(groupId)}/unarchive`, { parse: parseGroup });
}

/** `POST /groups/{id}/join`: joins an open group, or asks to join a closed one. Idempotent. */
export function joinGroup(api: ApiClient, groupId: string): Promise<ApiResult<JoinGroupResponse>> {
  return api.request('POST', `/groups/${id(groupId)}/join`, {
    parse: (data) => {
      if (!isRecord(data)) return undefined;
      const group = parseGroup(data.group);
      if (group === undefined) return undefined;
      // The group's viewer flags already say whether a request is pending.
      const request = data.request === null || data.request === undefined ? null : (parseJoinRequest(data.request) ?? null);
      return { group, request };
    },
  });
}

/** `DELETE /groups/{id}/join-request`: cancels the person's pending request. */
export function cancelJoinRequest(api: ApiClient, groupId: string): Promise<ApiResult<void>> {
  return api.request('DELETE', `/groups/${id(groupId)}/join-request`);
}

/** `GET /groups/{id}/join-requests`: pending requests, oldest first. */
export function listJoinRequests(api: ApiClient, groupId: string, signal?: AbortSignal): Promise<ApiResult<JoinRequestList>> {
  return api.request('GET', `/groups/${id(groupId)}/join-requests`, {
    signal,
    parse: (data) => {
      const items = isRecord(data) ? parseList(data.items, parseJoinRequest) : undefined;
      return items === undefined ? undefined : { items };
    },
  });
}

export function approveJoinRequest(api: ApiClient, groupId: string, requestId: string): Promise<ApiResult<void>> {
  return api.request('POST', `/groups/${id(groupId)}/join-requests/${id(requestId)}/approve`);
}

export function declineJoinRequest(api: ApiClient, groupId: string, requestId: string): Promise<ApiResult<void>> {
  return api.request('POST', `/groups/${id(groupId)}/join-requests/${id(requestId)}/decline`);
}

/** `GET /groups/{id}/members`: admins, then moderators, then members, each by name. */
export function listMembers(api: ApiClient, groupId: string, query: SearchPageQuery, signal?: AbortSignal): Promise<ApiResult<Page<GroupMember>>> {
  return api.request('GET', `/groups/${id(groupId)}/members`, {
    query: { q: query.q?.trim(), cursor: query.cursor, limit: query.limit ?? LIST_PAGE_SIZE },
    signal,
    parse: pageOf(parseGroupMember),
  });
}

/** `POST /groups/{id}/members`: 1–50 people; existing members are skipped. */
export function addMembers(api: ApiClient, groupId: string, userIds: readonly string[]): Promise<ApiResult<AddMembersResponse>> {
  return api.request('POST', `/groups/${id(groupId)}/members`, {
    body: { userIds },
    parse: (data) => (isRecord(data) && typeof data.added === 'number' ? { added: data.added } : undefined),
  });
}

export function changeMemberRole(api: ApiClient, groupId: string, userId: string, role: GroupRole): Promise<ApiResult<GroupMember>> {
  return api.request('PATCH', `/groups/${id(groupId)}/members/${id(userId)}`, { body: { role }, parse: parseGroupMember });
}

/** `DELETE /groups/{id}/members/{userId}`: removes someone, or leaves when it's the person's own ID. */
export function removeMember(api: ApiClient, groupId: string, userId: string): Promise<ApiResult<void>> {
  return api.request('DELETE', `/groups/${id(groupId)}/members/${id(userId)}`);
}

// Posts

/** `GET /groups/{id}/posts`: `pinned` is filled on the first page only. */
export function listGroupPosts(api: ApiClient, groupId: string, query: PageQuery, signal?: AbortSignal): Promise<ApiResult<GroupPostsPage>> {
  return api.request('GET', `/groups/${id(groupId)}/posts`, {
    query: { cursor: query.cursor, limit: query.limit ?? FEED_PAGE_SIZE },
    signal,
    parse: (data) => {
      const page = pageOf(parsePost)(data);
      if (page === undefined || !isRecord(data)) return undefined;
      return { ...page, pinned: parseList(data.pinned, parsePost) ?? [] };
    },
  });
}

/**
 * `POST /groups/{id}/posts`. Sending the composer's `Idempotency-Key` again (a retry after a lost
 * answer) returns the original post instead of a duplicate.
 */
export function createPost(api: ApiClient, groupId: string, body: string, idempotencyKey?: string): Promise<ApiResult<Post>> {
  return api.request('POST', `/groups/${id(groupId)}/posts`, {
    body: { body },
    headers: idempotencyKey === undefined ? undefined : { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey },
    parse: parsePost,
  });
}

export function getPost(api: ApiClient, postId: string, signal?: AbortSignal): Promise<ApiResult<Post>> {
  return api.request('GET', `/posts/${id(postId)}`, { signal, parse: parsePost });
}

export function editPost(api: ApiClient, postId: string, body: string): Promise<ApiResult<Post>> {
  return api.request('PATCH', `/posts/${id(postId)}`, { body: { body }, parse: parsePost });
}

export function deletePost(api: ApiClient, postId: string): Promise<ApiResult<void>> {
  return api.request('DELETE', `/posts/${id(postId)}`);
}

export function pinPost(api: ApiClient, postId: string): Promise<ApiResult<Post>> {
  return api.request('POST', `/posts/${id(postId)}/pin`, { parse: parsePost });
}

export function unpinPost(api: ApiClient, postId: string): Promise<ApiResult<Post>> {
  return api.request('DELETE', `/posts/${id(postId)}/pin`, { parse: parsePost });
}

// Feeds and hashtags

/** `GET /feed`: posts from the person's groups, newest first, with their marker from before this request. */
export function getFeed(api: ApiClient, query: PageQuery, signal?: AbortSignal): Promise<ApiResult<FeedPage>> {
  return api.request('GET', '/feed', {
    query: { cursor: query.cursor, limit: query.limit ?? FEED_PAGE_SIZE },
    signal,
    parse: (data) => {
      const page = pageOf(parsePost)(data);
      if (page === undefined || !isRecord(data)) return undefined;
      // A marker we can't read only costs the divider.
      return { ...page, seenPostId: typeof data.seenPostId === 'string' ? data.seenPostId : null };
    },
  });
}

/** `POST /feed/seen`: the server only ever moves the marker forward. */
export function markFeedSeen(api: ApiClient, postId: string): Promise<ApiResult<void>> {
  return api.request('POST', '/feed/seen', { body: { postId } });
}

/** `GET /hashtags?q=`: tags starting with `q`, most used first, counting only readable posts. */
export function searchHashtags(api: ApiClient, q: string, signal?: AbortSignal): Promise<ApiResult<HashtagList>> {
  return api.request('GET', '/hashtags', {
    query: { q: q.trim(), limit: HASHTAG_SUGGESTIONS },
    signal,
    parse: (data) => {
      const items = isRecord(data) ? parseList(data.items, parseHashtagCount) : undefined;
      return items === undefined ? undefined : { items };
    },
  });
}

/** `GET /hashtags/{tag}/posts`: the server normalises the tag and says which one it used. */
export function listHashtagPosts(api: ApiClient, tag: string, query: PageQuery, signal?: AbortSignal): Promise<ApiResult<HashtagPostsPage>> {
  return api.request('GET', `/hashtags/${id(tag)}/posts`, {
    query: { cursor: query.cursor, limit: query.limit ?? FEED_PAGE_SIZE },
    signal,
    parse: (data) => {
      const page = pageOf(parsePost)(data);
      if (page === undefined || !isRecord(data)) return undefined;
      return { ...page, tag: typeof data.tag === 'string' && data.tag !== '' ? data.tag : tag };
    },
  });
}

// Parsing. Lists drop malformed entries, so one bad record doesn't hide the rest.

function pageOf<T>(parseItem: (item: unknown) => T | undefined) {
  return (data: unknown): Page<T> | undefined => {
    if (!isRecord(data)) return undefined;
    const items = parseList(data.items, parseItem);
    const nextCursor = nullableText(data.nextCursor);
    return items === undefined || nextCursor === undefined ? undefined : { items, nextCursor };
  };
}

const PRIVACIES: readonly string[] = ['open', 'closed', 'secret'] satisfies GroupPrivacy[];
const ROLES: readonly string[] = ['admin', 'moderator', 'member'] satisfies GroupRole[];

/** A privacy the app doesn't know reads as secret: the app never claims a wider audience. */
export function parsePrivacy(value: unknown): GroupPrivacy {
  return typeof value === 'string' && PRIVACIES.includes(value) ? (value as GroupPrivacy) : 'secret';
}

/** Anything but "members" reads as "admins", the more restrictive mode. */
function parsePosting(value: unknown): GroupPosting {
  return value === 'members' ? 'members' : 'admins';
}

/** A role from a newer server reads as the plainest one. */
function parseRole(value: unknown): GroupRole {
  return typeof value === 'string' && ROLES.includes(value) ? (value as GroupRole) : 'member';
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export function parseGroupSummary(data: unknown): GroupSummary | undefined {
  if (!isRecord(data) || typeof data.id !== 'string' || typeof data.name !== 'string') return undefined;
  const archivedAt = nullableText(data.archivedAt);
  const lastPostAt = nullableText(data.lastPostAt);
  if (archivedAt === undefined || lastPostAt === undefined) return undefined;
  return {
    id: data.id,
    name: data.name,
    privacy: parsePrivacy(data.privacy),
    posting: parsePosting(data.posting),
    isCompany: data.isCompany === true,
    archivedAt,
    memberCount: count(data.memberCount),
    lastPostAt,
    viewerRole: data.viewerRole === null || data.viewerRole === undefined ? null : parseRole(data.viewerRole),
    // Only `true` counts. A server that doesn't send it yet: see listGroupsToPostIn and parseGroup.
    viewerCanPost: data.viewerCanPost === true,
  };
}

/** Only flags that are exactly `true` count. */
export function parseGroupViewer(data: unknown): GroupViewer {
  const flags = isRecord(data) ? data : {};
  return {
    pendingRequest: flags.pendingRequest === true,
    canPost: flags.canPost === true,
    canEdit: flags.canEdit === true,
    canArchive: flags.canArchive === true,
    canManageMembers: flags.canManageMembers === true,
    canChangeRoles: flags.canChangeRoles === true,
    canJoin: flags.canJoin === true,
    canRequest: flags.canRequest === true,
    canLeave: flags.canLeave === true,
  };
}

export function parseGroup(data: unknown): Group | undefined {
  const summary = parseGroupSummary(data);
  if (summary === undefined || !isRecord(data)) return undefined;
  if (data.description !== undefined && data.description !== null && typeof data.description !== 'string') return undefined;
  const viewer = parseGroupViewer(data.viewer);
  return {
    ...summary,
    // The same answer as viewer.canPost, which a server without viewerCanPost still sends.
    viewerCanPost: typeof data.viewerCanPost === 'boolean' ? summary.viewerCanPost : viewer.canPost,
    description: typeof data.description === 'string' ? data.description : '',
    createdAt: typeof data.createdAt === 'string' ? data.createdAt : '',
    viewer,
  };
}

export function parseGroupRef(data: unknown): GroupRef | undefined {
  if (!isRecord(data) || typeof data.id !== 'string' || typeof data.name !== 'string') return undefined;
  return { id: data.id, name: data.name, privacy: parsePrivacy(data.privacy) };
}

export function parseGroupMember(data: unknown): GroupMember | undefined {
  if (!isRecord(data)) return undefined;
  const user = parseUserSummary(data.user);
  if (user === undefined) return undefined;
  return { user, role: parseRole(data.role), joinedAt: typeof data.joinedAt === 'string' ? data.joinedAt : '' };
}

export function parseJoinRequest(data: unknown): JoinRequest | undefined {
  if (!isRecord(data) || typeof data.id !== 'string') return undefined;
  const user = parseUserSummary(data.user);
  if (user === undefined) return undefined;
  return { id: data.id, user, createdAt: typeof data.createdAt === 'string' ? data.createdAt : '' };
}

export function parsePostViewer(data: unknown): PostViewer {
  const flags = isRecord(data) ? data : {};
  return { canEdit: flags.canEdit === true, canDelete: flags.canDelete === true, canPin: flags.canPin === true };
}

export function parsePost(data: unknown): Post | undefined {
  if (!isRecord(data) || typeof data.id !== 'string' || typeof data.body !== 'string') return undefined;
  const group = parseGroupRef(data.group);
  const author = parseUserSummary(data.author);
  const editedAt = nullableText(data.editedAt);
  if (group === undefined || author === undefined || editedAt === undefined) return undefined;
  return {
    id: data.id,
    group,
    author,
    body: data.body,
    createdAt: typeof data.createdAt === 'string' ? data.createdAt : '',
    editedAt,
    pinned: data.pinned === true,
    viewer: parsePostViewer(data.viewer),
  };
}

function parseHashtagCount(data: unknown): HashtagCount | undefined {
  if (!isRecord(data) || typeof data.tag !== 'string' || data.tag === '') return undefined;
  return { tag: data.tag, postCount: count(data.postCount) };
}
