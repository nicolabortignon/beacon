// Typed calls for the groups, posts, feeds and hashtags endpoints, compiled against the server's
// OpenAPI contract as generated into @beacon/api (./contract.ts): paths, request bodies, queries and
// answers. As in accountsApi.ts, every answer is parsed before screens see it, so a malformed answer
// becomes an `invalid-response` error, not a crash.
//
// What the person may do always comes from the server's `viewer` flags and `viewerCanPost`. A flag
// the server leaves out reads as false, and a role, privacy or posting mode from a newer server reads
// as the most restrictive one, so the app never offers more than the server allows or claims a wider
// audience.

import type { components } from '@beacon/api';
import { IDEMPOTENCY_KEY_HEADER, type Page } from '@beacon/core';
import { parseUserSummary } from './accountsApi';
import { isRecord, type ApiClient, type ApiResult } from './api';
import { contractPath, type QueryParams, type RequestJson, type ResponseJson } from './contract';
import { noPostReactions, parseFaces, parsePoll, parsePostReactionSummary } from './engagementApi';
import { parseAttachment, parseLinkPreview } from './mediaApi';
import { nullableText, parseEvery, parseList } from './parsing';

type Schemas = components['schemas'];
type GroupPrivacy = Schemas['GroupPrivacy'];
type GroupPosting = Schemas['GroupPosting'];
type GroupRole = Schemas['GroupRole'];

/** Posts per feed page: the server's default (it allows up to 50). */
export const FEED_PAGE_SIZE = 20;
/** Rows per page of Discover and member lists, which are short rows. */
export const LIST_PAGE_SIZE = 30;
/** Hashtag suggestions in the composer (the server allows up to 20). */
export const HASHTAG_SUGGESTIONS = 10;

type GroupsQuery = QueryParams<'/groups', 'get'>;
type MembersQuery = QueryParams<'/groups/{id}/members', 'get'>;
type PostsQuery = QueryParams<'/groups/{id}/posts', 'get'>;

export interface PageQuery {
  /** Null for the first page. */
  readonly cursor?: PostsQuery['cursor'] | null;
  readonly limit?: PostsQuery['limit'];
}

export interface SearchPageQuery extends PageQuery {
  readonly q?: MembersQuery['q'];
}

/** A page query as the contract names it: the first page sends no cursor. */
function pageQuery(query: PageQuery): PostsQuery {
  return { cursor: query.cursor ?? undefined, limit: query.limit ?? FEED_PAGE_SIZE };
}

// Groups

/** `GET /groups?scope=mine`: all of the person's groups (up to 500), the company group first. */
export function listMyGroups(api: ApiClient, signal?: AbortSignal): Promise<ApiResult<ResponseJson<'/groups', 'get'>>> {
  const query: GroupsQuery = { scope: 'mine' };
  return api.request('GET', contractPath('/groups'), { query, signal, parse: pageOf(parseGroupSummary) });
}

/** `GET /groups?scope=discover`: open and closed groups the person isn't in, by name. */
export function discoverGroups(api: ApiClient, query: SearchPageQuery, signal?: AbortSignal): Promise<ApiResult<ResponseJson<'/groups', 'get'>>> {
  const discover: GroupsQuery = { scope: 'discover', q: query.q?.trim(), cursor: query.cursor ?? undefined, limit: query.limit ?? LIST_PAGE_SIZE };
  return api.request('GET', contractPath('/groups'), { query: discover, signal, parse: pageOf(parseGroupSummary) });
}

/** `POST /groups`: the creator becomes the group's admin. */
export function createGroup(api: ApiClient, request: RequestJson<'/groups', 'post'>): Promise<ApiResult<ResponseJson<'/groups', 'post', 201>>> {
  return api.request('POST', contractPath('/groups'), { body: request, parse: parseGroup });
}

export function getGroup(api: ApiClient, groupId: string, signal?: AbortSignal): Promise<ApiResult<ResponseJson<'/groups/{id}', 'get'>>> {
  return api.request('GET', contractPath('/groups/{id}', { id: groupId }), { signal, parse: parseGroup });
}

/** `PATCH /groups/{id}` with only the fields that changed. */
export function updateGroup(
  api: ApiClient,
  groupId: string,
  update: RequestJson<'/groups/{id}', 'patch'>,
): Promise<ApiResult<ResponseJson<'/groups/{id}', 'patch'>>> {
  return api.request('PATCH', contractPath('/groups/{id}', { id: groupId }), { body: update, parse: parseGroup });
}

export function archiveGroup(api: ApiClient, groupId: string): Promise<ApiResult<ResponseJson<'/groups/{id}/archive', 'post'>>> {
  return api.request('POST', contractPath('/groups/{id}/archive', { id: groupId }), { parse: parseGroup });
}

export function unarchiveGroup(api: ApiClient, groupId: string): Promise<ApiResult<ResponseJson<'/groups/{id}/unarchive', 'post'>>> {
  return api.request('POST', contractPath('/groups/{id}/unarchive', { id: groupId }), { parse: parseGroup });
}

/** `POST /groups/{id}/join`: joins an open group, or asks to join a closed one. Idempotent. */
export function joinGroup(api: ApiClient, groupId: string): Promise<ApiResult<ResponseJson<'/groups/{id}/join', 'post'>>> {
  return api.request('POST', contractPath('/groups/{id}/join', { id: groupId }), {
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
  return api.request('DELETE', contractPath('/groups/{id}/join-request', { id: groupId }));
}

/** `GET /groups/{id}/join-requests`: pending requests, oldest first. */
export function listJoinRequests(api: ApiClient, groupId: string, signal?: AbortSignal): Promise<ApiResult<ResponseJson<'/groups/{id}/join-requests', 'get'>>> {
  return api.request('GET', contractPath('/groups/{id}/join-requests', { id: groupId }), {
    signal,
    parse: (data) => {
      const items = isRecord(data) ? parseList(data.items, parseJoinRequest) : undefined;
      return items === undefined ? undefined : { items };
    },
  });
}

export function approveJoinRequest(api: ApiClient, groupId: string, requestId: string): Promise<ApiResult<void>> {
  return api.request('POST', contractPath('/groups/{id}/join-requests/{requestId}/approve', { id: groupId, requestId }));
}

export function declineJoinRequest(api: ApiClient, groupId: string, requestId: string): Promise<ApiResult<void>> {
  return api.request('POST', contractPath('/groups/{id}/join-requests/{requestId}/decline', { id: groupId, requestId }));
}

/** `GET /groups/{id}/members`: admins, then moderators, then members, each by name. */
export function listMembers(
  api: ApiClient,
  groupId: string,
  query: SearchPageQuery,
  signal?: AbortSignal,
): Promise<ApiResult<ResponseJson<'/groups/{id}/members', 'get'>>> {
  const members: MembersQuery = { q: query.q?.trim(), cursor: query.cursor ?? undefined, limit: query.limit ?? LIST_PAGE_SIZE };
  return api.request('GET', contractPath('/groups/{id}/members', { id: groupId }), { query: members, signal, parse: pageOf(parseGroupMember) });
}

/** `POST /groups/{id}/members`: 1–50 people; existing members are skipped. */
export function addMembers(api: ApiClient, groupId: string, userIds: readonly string[]): Promise<ApiResult<ResponseJson<'/groups/{id}/members', 'post'>>> {
  const body: RequestJson<'/groups/{id}/members', 'post'> = { userIds: [...userIds] };
  return api.request('POST', contractPath('/groups/{id}/members', { id: groupId }), {
    body,
    parse: (data) => (isRecord(data) && typeof data.added === 'number' ? { added: data.added } : undefined),
  });
}

export function changeMemberRole(
  api: ApiClient,
  groupId: string,
  userId: string,
  role: GroupRole,
): Promise<ApiResult<ResponseJson<'/groups/{id}/members/{userId}', 'patch'>>> {
  const body: RequestJson<'/groups/{id}/members/{userId}', 'patch'> = { role };
  return api.request('PATCH', contractPath('/groups/{id}/members/{userId}', { id: groupId, userId }), { body, parse: parseGroupMember });
}

/** `DELETE /groups/{id}/members/{userId}`: removes someone, or leaves when it's the person's own ID. */
export function removeMember(api: ApiClient, groupId: string, userId: string): Promise<ApiResult<void>> {
  return api.request('DELETE', contractPath('/groups/{id}/members/{userId}', { id: groupId, userId }));
}

// Posts

/** `GET /groups/{id}/posts`: `pinned` is filled on the first page only. */
export function listGroupPosts(
  api: ApiClient,
  groupId: string,
  query: PageQuery,
  signal?: AbortSignal,
): Promise<ApiResult<ResponseJson<'/groups/{id}/posts', 'get'>>> {
  return api.request('GET', contractPath('/groups/{id}/posts', { id: groupId }), {
    query: pageQuery(query),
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
 * answer) returns the original post instead of a duplicate. `request` is the whole new post: its
 * body, attachments, poll and link preview setting (`createRequest` in composer/submission.ts).
 */
export function createPost(
  api: ApiClient,
  groupId: string,
  request: RequestJson<'/groups/{id}/posts', 'post'>,
  idempotencyKey?: string,
): Promise<ApiResult<ResponseJson<'/groups/{id}/posts', 'post', 201>>> {
  return api.request('POST', contractPath('/groups/{id}/posts', { id: groupId }), {
    body: request,
    headers: idempotencyKey === undefined ? undefined : { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey },
    parse: parsePost,
  });
}

export function getPost(api: ApiClient, postId: string, signal?: AbortSignal): Promise<ApiResult<ResponseJson<'/posts/{id}', 'get'>>> {
  return api.request('GET', contractPath('/posts/{id}', { id: postId }), { signal, parse: parsePost });
}

/** `PATCH /posts/{id}` with at least one field; `attachments` replaces the whole list. */
export function editPost(api: ApiClient, postId: string, update: RequestJson<'/posts/{id}', 'patch'>): Promise<ApiResult<ResponseJson<'/posts/{id}', 'patch'>>> {
  return api.request('PATCH', contractPath('/posts/{id}', { id: postId }), { body: update, parse: parsePost });
}

export function deletePost(api: ApiClient, postId: string): Promise<ApiResult<void>> {
  return api.request('DELETE', contractPath('/posts/{id}', { id: postId }));
}

export function pinPost(api: ApiClient, postId: string): Promise<ApiResult<ResponseJson<'/posts/{id}/pin', 'post'>>> {
  return api.request('POST', contractPath('/posts/{id}/pin', { id: postId }), { parse: parsePost });
}

export function unpinPost(api: ApiClient, postId: string): Promise<ApiResult<ResponseJson<'/posts/{id}/pin', 'delete'>>> {
  return api.request('DELETE', contractPath('/posts/{id}/pin', { id: postId }), { parse: parsePost });
}

// Feeds and hashtags

/** `GET /feed`: posts from the person's groups, newest first, with their marker from before this request. */
export function getFeed(api: ApiClient, query: PageQuery, signal?: AbortSignal): Promise<ApiResult<ResponseJson<'/feed', 'get'>>> {
  const feed: QueryParams<'/feed', 'get'> = pageQuery(query);
  return api.request('GET', contractPath('/feed'), {
    query: feed,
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
  const body: RequestJson<'/feed/seen', 'post'> = { postId };
  return api.request('POST', contractPath('/feed/seen'), { body });
}

/** `GET /hashtags?q=`: tags starting with `q`, most used first, counting only readable posts. */
export function searchHashtags(api: ApiClient, q: string, signal?: AbortSignal): Promise<ApiResult<ResponseJson<'/hashtags', 'get'>>> {
  const query: QueryParams<'/hashtags', 'get'> = { q: q.trim(), limit: HASHTAG_SUGGESTIONS };
  return api.request('GET', contractPath('/hashtags'), {
    query,
    signal,
    parse: (data) => {
      const items = isRecord(data) ? parseList(data.items, parseHashtagCount) : undefined;
      return items === undefined ? undefined : { items };
    },
  });
}

/** `GET /hashtags/{tag}/posts`: the server normalises the tag and says which one it used. */
export function listHashtagPosts(
  api: ApiClient,
  tag: string,
  query: PageQuery,
  signal?: AbortSignal,
): Promise<ApiResult<ResponseJson<'/hashtags/{tag}/posts', 'get'>>> {
  const posts: QueryParams<'/hashtags/{tag}/posts', 'get'> = pageQuery(query);
  return api.request('GET', contractPath('/hashtags/{tag}/posts', { tag }), {
    query: posts,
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

export function parseGroupSummary(data: unknown): Schemas['GroupSummary'] | undefined {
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
    // Only `true` counts.
    viewerCanPost: data.viewerCanPost === true,
  };
}

/** Only flags that are exactly `true` count. */
export function parseGroupViewer(data: unknown): Schemas['GroupViewer'] {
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
    isRequired: flags.isRequired === true,
  };
}

export function parseGroup(data: unknown): Schemas['Group'] | undefined {
  const summary = parseGroupSummary(data);
  if (summary === undefined || !isRecord(data)) return undefined;
  if (data.description !== undefined && data.description !== null && typeof data.description !== 'string') return undefined;
  const viewer = parseGroupViewer(data.viewer);
  return {
    ...summary,
    description: typeof data.description === 'string' ? data.description : '',
    createdAt: typeof data.createdAt === 'string' ? data.createdAt : '',
    viewer,
  };
}

export function parseGroupRef(data: unknown): Schemas['GroupRef'] | undefined {
  if (!isRecord(data) || typeof data.id !== 'string' || typeof data.name !== 'string') return undefined;
  return { id: data.id, name: data.name, privacy: parsePrivacy(data.privacy) };
}

export function parseGroupMember(data: unknown): Schemas['GroupMember'] | undefined {
  if (!isRecord(data)) return undefined;
  const user = parseUserSummary(data.user);
  if (user === undefined) return undefined;
  return {
    user,
    role: parseRole(data.role),
    joinedAt: typeof data.joinedAt === 'string' ? data.joinedAt : '',
    // Shown only to those who manage the group's members; anything else is "not said".
    isRequired: typeof data.isRequired === 'boolean' ? data.isRequired : null,
  };
}

export function parseJoinRequest(data: unknown): Schemas['JoinRequest'] | undefined {
  if (!isRecord(data) || typeof data.id !== 'string') return undefined;
  const user = parseUserSummary(data.user);
  if (user === undefined) return undefined;
  return { id: data.id, user, createdAt: typeof data.createdAt === 'string' ? data.createdAt : '' };
}

/** Only flags that are exactly `true` count. */
export function parsePostViewer(data: unknown): Schemas['PostViewer'] {
  const flags = isRecord(data) ? data : {};
  return {
    canEdit: flags.canEdit === true,
    canDelete: flags.canDelete === true,
    canPin: flags.canPin === true,
    canComment: flags.canComment === true,
    canReact: flags.canReact === true,
    canSeeSeenBy: flags.canSeeSeenBy === true,
    // The person's own settings (Alpheratz); a server without them reads as none.
    saved: flags.saved === true,
    following: flags.following === true,
    muted: flags.muted === true,
  };
}

/**
 * A post. Of the parts v0.0.4 adds, one that a server older than 0.0.4 leaves out reads as empty, but
 * one that is there must be well-formed: a malformed attachment, poll or reaction summary makes the
 * post malformed, since showing it without them would misrepresent it. A link preview that can't be
 * read only costs the card.
 */
export function parsePost(data: unknown): Schemas['Post'] | undefined {
  if (!isRecord(data) || typeof data.id !== 'string' || typeof data.body !== 'string') return undefined;
  const group = parseGroupRef(data.group);
  const author = parseUserSummary(data.author);
  const editedAt = nullableText(data.editedAt);
  if (group === undefined || author === undefined || editedAt === undefined) return undefined;
  const attachments = data.attachments === undefined ? [] : parseEvery(data.attachments, parseAttachment);
  const poll = data.poll === undefined || data.poll === null ? null : parsePoll(data.poll);
  const reactions = data.reactions === undefined ? noPostReactions() : parsePostReactionSummary(data.reactions);
  if (attachments === undefined || poll === undefined || reactions === undefined) return undefined;
  return {
    id: data.id,
    group,
    author,
    body: data.body,
    createdAt: typeof data.createdAt === 'string' ? data.createdAt : '',
    editedAt,
    pinned: data.pinned === true,
    attachments,
    linkPreview: parseLinkPreview(data.linkPreview) ?? null,
    linkPreviewOff: data.linkPreviewOff === true,
    poll,
    reactions,
    commentCount: count(data.commentCount),
    seenCount: count(data.seenCount),
    recentlySeenBy: parseFaces(data.recentlySeenBy),
    viewer: parsePostViewer(data.viewer),
  };
}

function parseHashtagCount(data: unknown): Schemas['HashtagCount'] | undefined {
  if (!isRecord(data) || typeof data.tag !== 'string' || data.tag === '') return undefined;
  return { tag: data.tag, postCount: count(data.postCount) };
}
