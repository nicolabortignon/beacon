import type { Group, Post, UserSummary } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import { createApiClient, type ApiFetch, type ApiResult } from './api';
import {
  addMembers,
  approveJoinRequest,
  archiveGroup,
  cancelJoinRequest,
  changeMemberRole,
  createGroup,
  createPost,
  declineJoinRequest,
  deletePost,
  discoverGroups,
  editPost,
  getFeed,
  getGroup,
  getPost,
  joinGroup,
  listGroupPosts,
  listHashtagPosts,
  listJoinRequests,
  listMembers,
  listGroupsToPostIn,
  listMyGroups,
  markFeedSeen,
  parseGroup,
  parsePost,
  pinPost,
  removeMember,
  searchHashtags,
  unarchiveGroup,
  unpinPost,
  updateGroup,
} from './groupsApi';

const BASE = 'https://beacon.example.com';
const ada: UserSummary = { id: 'u-ada', displayName: 'Ada Lovelace', jobTitle: 'Engineer', department: null };

const group: Group = {
  id: 'g-1',
  name: 'Design',
  privacy: 'closed',
  posting: 'members',
  isCompany: false,
  archivedAt: null,
  memberCount: 12,
  lastPostAt: '2026-12-31T09:00:00Z',
  viewerRole: 'admin',
  viewerCanPost: true,
  description: 'Pixels and plans',
  createdAt: '2026-12-01T09:00:00Z',
  viewer: {
    pendingRequest: false,
    canPost: true,
    canEdit: true,
    canArchive: true,
    canManageMembers: true,
    canChangeRoles: true,
    canJoin: false,
    canRequest: false,
    canLeave: true,
  },
};

const post = (id: string, overrides: Partial<Post> = {}): Post => ({
  id,
  group: { id: 'g-1', name: 'Design', privacy: 'closed' },
  author: ada,
  body: 'Hello **team**',
  createdAt: '2026-12-31T09:00:00Z',
  editedAt: null,
  pinned: false,
  viewer: { canEdit: true, canDelete: true, canPin: false },
  ...overrides,
});

function answering(status: number, body?: unknown) {
  const fetch = vi.fn<ApiFetch>(async () => ({
    status,
    headers: { get: () => null },
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  }));
  return { fetch, api: createApiClient({ baseUrl: BASE, token: 'tok', fetch }) };
}

/** The method, URL and JSON body of the first request. */
function sent(fetch: ReturnType<typeof answering>['fetch']) {
  const [url, init] = fetch.mock.calls[0]!;
  return { method: init.method, url: url.replace(`${BASE}/api/v1`, ''), body: init.body === undefined ? undefined : JSON.parse(init.body) };
}

describe('requests', () => {
  const cases: [string, (api: ReturnType<typeof answering>['api']) => Promise<ApiResult<unknown>>, unknown, { method: string; url: string; body?: unknown }][] = [
    ['my groups', (api) => listMyGroups(api), { items: [], nextCursor: null }, { method: 'GET', url: '/groups?scope=mine' }],
    [
      'discover, with a trimmed search and the next page',
      (api) => discoverGroups(api, { q: ' des ', cursor: 'c2' }),
      { items: [], nextCursor: null },
      { method: 'GET', url: '/groups?scope=discover&q=des&cursor=c2&limit=30' },
    ],
    [
      'create a group',
      (api) => createGroup(api, { name: 'Design', privacy: 'closed', posting: 'members' }),
      group,
      { method: 'POST', url: '/groups', body: { name: 'Design', privacy: 'closed', posting: 'members' } },
    ],
    ['a group', (api) => getGroup(api, 'g-1'), group, { method: 'GET', url: '/groups/g-1' }],
    ['edit a group', (api) => updateGroup(api, 'g-1', { name: 'UX' }), group, { method: 'PATCH', url: '/groups/g-1', body: { name: 'UX' } }],
    ['archive', (api) => archiveGroup(api, 'g-1'), group, { method: 'POST', url: '/groups/g-1/archive' }],
    ['unarchive', (api) => unarchiveGroup(api, 'g-1'), group, { method: 'POST', url: '/groups/g-1/unarchive' }],
    ['join', (api) => joinGroup(api, 'g-1'), { group, request: null }, { method: 'POST', url: '/groups/g-1/join' }],
    ['cancel a request', (api) => cancelJoinRequest(api, 'g-1'), undefined, { method: 'DELETE', url: '/groups/g-1/join-request' }],
    ['pending requests', (api) => listJoinRequests(api, 'g-1'), { items: [] }, { method: 'GET', url: '/groups/g-1/join-requests' }],
    ['approve', (api) => approveJoinRequest(api, 'g-1', 'r-1'), undefined, { method: 'POST', url: '/groups/g-1/join-requests/r-1/approve' }],
    ['decline', (api) => declineJoinRequest(api, 'g-1', 'r-1'), undefined, { method: 'POST', url: '/groups/g-1/join-requests/r-1/decline' }],
    [
      'members',
      (api) => listMembers(api, 'g-1', { q: 'ada', cursor: null }),
      { items: [], nextCursor: null },
      { method: 'GET', url: '/groups/g-1/members?q=ada&limit=30' },
    ],
    ['add members', (api) => addMembers(api, 'g-1', ['u-1', 'u-2']), { added: 2 }, { method: 'POST', url: '/groups/g-1/members', body: { userIds: ['u-1', 'u-2'] } }],
    [
      'change a role',
      (api) => changeMemberRole(api, 'g-1', 'u-ada', 'moderator'),
      { user: ada, role: 'moderator', joinedAt: '' },
      { method: 'PATCH', url: '/groups/g-1/members/u-ada', body: { role: 'moderator' } },
    ],
    ['remove or leave', (api) => removeMember(api, 'g-1', 'u-ada'), undefined, { method: 'DELETE', url: '/groups/g-1/members/u-ada' }],
    [
      'group posts',
      (api) => listGroupPosts(api, 'g-1', { cursor: 'c3' }),
      { pinned: [], items: [], nextCursor: null },
      { method: 'GET', url: '/groups/g-1/posts?cursor=c3&limit=20' },
    ],
    ['a post', (api) => getPost(api, 'p-1'), post('p-1'), { method: 'GET', url: '/posts/p-1' }],
    ['edit a post', (api) => editPost(api, 'p-1', 'New text'), post('p-1'), { method: 'PATCH', url: '/posts/p-1', body: { body: 'New text' } }],
    ['delete a post', (api) => deletePost(api, 'p-1'), undefined, { method: 'DELETE', url: '/posts/p-1' }],
    ['pin', (api) => pinPost(api, 'p-1'), post('p-1'), { method: 'POST', url: '/posts/p-1/pin' }],
    ['unpin', (api) => unpinPost(api, 'p-1'), post('p-1'), { method: 'DELETE', url: '/posts/p-1/pin' }],
    ['the home feed', (api) => getFeed(api, {}), { items: [], nextCursor: null, seenPostId: null }, { method: 'GET', url: '/feed?limit=20' }],
    ['mark the feed seen', (api) => markFeedSeen(api, 'p-9'), undefined, { method: 'POST', url: '/feed/seen', body: { postId: 'p-9' } }],
    ['hashtag suggestions', (api) => searchHashtags(api, ' des'), { items: [] }, { method: 'GET', url: '/hashtags?q=des&limit=10' }],
  ];

  it.each(cases)('%s', async (_name, call, answer, expected) => {
    const { fetch, api } = answering(200, answer);
    const result = await call(api);
    expect(result.ok).toBe(true);
    expect(sent(fetch)).toEqual({ body: undefined, ...expected });
  });

  it('encodes IDs and tags in paths, including non-Latin tags', async () => {
    const { fetch, api } = answering(200, { tag: 'café', items: [], nextCursor: null });
    await listHashtagPosts(api, 'café/x', {});
    expect(sent(fetch).url).toBe('/hashtags/caf%C3%A9%2Fx/posts?limit=20');
  });

  it("sends the composer's Idempotency-Key with a new post, and none when there isn't one", async () => {
    const first = answering(201, post('p-1'));
    expect(await createPost(first.api, 'g-1', 'Hello', 'key-123')).toEqual({ ok: true, data: post('p-1') });
    expect(first.fetch.mock.calls[0]![1].headers['Idempotency-Key']).toBe('key-123');
    expect(sent(first.fetch)).toEqual({ method: 'POST', url: '/groups/g-1/posts', body: { body: 'Hello' } });

    const second = answering(201, post('p-2'));
    await createPost(second.api, 'g-1', 'Hello');
    expect(second.fetch.mock.calls[0]![1].headers).not.toHaveProperty('Idempotency-Key');
  });
});

describe('parsing', () => {
  it('reads a group exactly as the contract describes it', () => {
    expect(parseGroup(group)).toEqual(group);
  });

  it('offers nothing the server did not allow: missing or non-true viewer flags are false', () => {
    const parsed = parseGroup({ ...group, viewer: { canPost: 'yes', canJoin: 1, canLeave: true } });
    expect(parsed?.viewer).toEqual({
      pendingRequest: false,
      canPost: false,
      canEdit: false,
      canArchive: false,
      canManageMembers: false,
      canChangeRoles: false,
      canJoin: false,
      canRequest: false,
      canLeave: true,
    });
    expect(parseGroup({ ...group, viewer: undefined })?.viewer.canPost).toBe(false);
    expect(parsePost({ ...post('p-1'), viewer: null })?.viewer).toEqual({ canEdit: false, canDelete: false, canPin: false });
  });

  it('reads viewerCanPost, which a group without it takes from viewer.canPost', () => {
    const { viewerCanPost: _left, ...older } = group;
    expect(parseGroup(older)?.viewerCanPost).toBe(true);
    expect(parseGroup({ ...older, viewer: { ...group.viewer, canPost: false } })?.viewerCanPost).toBe(false);
    expect(parseGroup({ ...group, viewerCanPost: 'yes', viewer: { ...group.viewer, canPost: false } })?.viewerCanPost).toBe(false);
    expect(parseGroup({ ...group, viewerCanPost: false })?.viewerCanPost).toBe(false);
  });

  it('says whether the person’s groups came with viewerCanPost, so the composer knows whether to ask', async () => {
    const { viewerCanPost: _left, viewer: _viewer, description: _description, createdAt: _createdAt, ...summary } = group;
    const told = answering(200, { items: [{ ...summary, viewerCanPost: true }, { ...summary, id: 'g-2', viewerCanPost: false }], nextCursor: null });
    const toldResult = await listGroupsToPostIn(told.api);
    expect(toldResult.ok && toldResult.data).toMatchObject({ canPostKnown: true, items: [{ viewerCanPost: true }, { viewerCanPost: false }] });
    const silent = answering(200, { items: [summary], nextCursor: null });
    const silentResult = await listGroupsToPostIn(silent.api);
    expect(silentResult.ok && silentResult.data).toMatchObject({ canPostKnown: false, items: [{ viewerCanPost: false }] });
    expect(sent(silent.fetch)).toMatchObject({ method: 'GET', url: '/groups?scope=mine' });
  });

  it('reads values from a newer server as the most restrictive ones', () => {
    const parsed = parseGroup({ ...group, privacy: 'unlisted', posting: 'owners', viewerRole: 'owner' });
    expect(parsed).toMatchObject({ privacy: 'secret', posting: 'admins', viewerRole: 'member' });
    expect(parseGroup({ ...group, viewerRole: null })?.viewerRole).toBeNull();
  });

  it('rejects groups and posts without the fields screens rely on', () => {
    expect(parseGroup({ ...group, name: 42 })).toBeUndefined();
    expect(parseGroup({ ...group, archivedAt: 5 })).toBeUndefined();
    expect(parsePost({ ...post('p-1'), body: null })).toBeUndefined();
    expect(parsePost({ ...post('p-1'), author: { id: 'u' } })).toBeUndefined();
    expect(parsePost({ ...post('p-1'), group: null })).toBeUndefined();
  });

  it('drops malformed posts but keeps the rest of the page', async () => {
    const { api } = answering(200, { items: [post('p-2'), { id: 'broken' }, post('p-1')], nextCursor: 'c2', seenPostId: 'p-1' });
    const result = await getFeed(api, {});
    expect(result).toEqual({ ok: true, data: { items: [post('p-2'), post('p-1')], nextCursor: 'c2', seenPostId: 'p-1' } });
  });

  it('treats a page that is not a page as an unexpected answer', async () => {
    const { api } = answering(200, { items: 'nope', nextCursor: null });
    expect(await getFeed(api, {})).toEqual({ ok: false, error: { kind: 'invalid-response', status: 200 } });
  });

  it('reads pinned posts on group feeds, and an empty list when the server leaves them out', async () => {
    const withPinned = answering(200, { pinned: [post('p-0', { pinned: true })], items: [post('p-1')], nextCursor: null });
    expect(await listGroupPosts(withPinned.api, 'g-1', {})).toMatchObject({ ok: true, data: { pinned: [{ id: 'p-0' }], items: [{ id: 'p-1' }] } });
    const later = answering(200, { items: [post('p-1')], nextCursor: null });
    expect(await listGroupPosts(later.api, 'g-1', { cursor: 'c2' })).toMatchObject({ ok: true, data: { pinned: [] } });
  });

  it('keeps the joined group even when the request in the answer is unreadable', async () => {
    const { api } = answering(200, { group: { ...group, viewer: { ...group.viewer, pendingRequest: true } }, request: { id: 7 } });
    expect(await joinGroup(api, 'g-1')).toMatchObject({ ok: true, data: { request: null, group: { viewer: { pendingRequest: true } } } });
  });

  it('falls back to the requested tag when the answer leaves it out', async () => {
    const { api } = answering(200, { items: [], nextCursor: null });
    expect(await listHashtagPosts(api, 'design', {})).toMatchObject({ ok: true, data: { tag: 'design' } });
  });
});
