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
  listMyGroups,
  markFeedSeen,
  parseGroup,
  parseGroupMember,
  parsePost,
  pinPost,
  removeMember,
  searchHashtags,
  unarchiveGroup,
  unpinPost,
  updateGroup,
} from './groupsApi';
import { noReactionsFixture, postPlaceholders, postViewer } from '../test/fixtures';

/** Someone on a post's faces. */
function face(n: number): UserSummary {
  return { id: `u-${n}`, displayName: `Person ${n}`, jobTitle: null, department: null, photo: n % 2 === 0 ? { thumb: `/api/v1/media/0192f1e4-7c3a-7d2e-9b10-3f6e8a1c2d4${n}/thumb`, large: `/api/v1/media/0192f1e4-7c3a-7d2e-9b10-3f6e8a1c2d4${n}/large` } : null };
}

const BASE = 'https://beacon.example.com';
const ada: UserSummary = { id: 'u-ada', displayName: 'Ada Lovelace', jobTitle: 'Engineer', department: null, photo: null };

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
    isRequired: false,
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
  ...postPlaceholders(),
  viewer: postViewer({ canEdit: true, canDelete: true }),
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
      { user: ada, role: 'moderator', joinedAt: '', isRequired: true },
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
    ['edit a post', (api) => editPost(api, 'p-1', { body: 'New text' }), post('p-1'), { method: 'PATCH', url: '/posts/p-1', body: { body: 'New text' } }],
    [
      'change a post’s attachments and turn its link preview off',
      (api) => editPost(api, 'p-1', { attachments: [{ id: 'm-1', altText: 'Whiteboard' }], linkPreview: false }),
      post('p-1'),
      { method: 'PATCH', url: '/posts/p-1', body: { attachments: [{ id: 'm-1', altText: 'Whiteboard' }], linkPreview: false } },
    ],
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
    expect(await createPost(first.api, 'g-1', { body: 'Hello' }, 'key-123')).toEqual({ ok: true, data: post('p-1') });
    expect(first.fetch.mock.calls[0]![1].headers['Idempotency-Key']).toBe('key-123');
    expect(sent(first.fetch)).toEqual({ method: 'POST', url: '/groups/g-1/posts', body: { body: 'Hello' } });

    const second = answering(201, post('p-2'));
    await createPost(second.api, 'g-1', { body: 'Hello' });
    expect(second.fetch.mock.calls[0]![1].headers).not.toHaveProperty('Idempotency-Key');
  });

  it('sends a new post’s poll with its body', async () => {
    const { fetch, api } = answering(201, post('p-3'));
    const poll = { options: ['Tea', 'Coffee'], multipleChoice: true, closesAt: null };
    await createPost(api, 'g-1', { body: 'Which?', poll }, 'key-9');
    expect(sent(fetch)).toEqual({ method: 'POST', url: '/groups/g-1/posts', body: { body: 'Which?', poll } });
  });

  it('sends a new post’s attachments and link preview setting', async () => {
    const { fetch, api } = answering(201, post('p-1'));
    await createPost(api, 'g-1', { body: '', attachments: [{ id: 'm-1', altText: '' }, { id: 'm-2' }], linkPreview: false });
    expect(sent(fetch).body).toEqual({ body: '', attachments: [{ id: 'm-1', altText: '' }, { id: 'm-2' }], linkPreview: false });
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
      isRequired: false,
    });
    expect(parseGroup({ ...group, viewer: undefined })?.viewer.canPost).toBe(false);
    expect(parseGroup({ ...group, viewer: { isRequired: true } })?.viewer.isRequired).toBe(true);
    expect(parseGroup({ ...group, viewer: { isRequired: 'yes' } })?.viewer.isRequired).toBe(false);
    expect(parsePost({ ...post('p-1'), viewer: null })?.viewer).toEqual(postViewer());
    expect(parsePost({ ...post('p-1'), viewer: { canComment: true, canReact: 'yes', canSeeSeenBy: 1 } })?.viewer).toEqual(
      postViewer({ canComment: true }),
    );
    expect(parsePost({ ...post('p-1'), viewer: { saved: true, following: 'yes', muted: 1 } })?.viewer).toEqual(postViewer({ saved: true }));
    expect(parsePost({ ...post('p-1'), viewer: { following: true, muted: true } })?.viewer).toEqual(postViewer({ following: true, muted: true }));
  });

  it('reads whether a member is required only when the server says so', () => {
    const ada = { id: 'u-ada', displayName: 'Ada', jobTitle: null, department: null, photo: null };
    expect(parseGroupMember({ user: ada, role: 'member', joinedAt: '', isRequired: true })?.isRequired).toBe(true);
    expect(parseGroupMember({ user: ada, role: 'member', joinedAt: '', isRequired: false })?.isRequired).toBe(false);
    expect(parseGroupMember({ user: ada, role: 'member', joinedAt: '' })?.isRequired).toBeNull();
    expect(parseGroupMember({ user: ada, role: 'member', joinedAt: '', isRequired: 'yes' })?.isRequired).toBeNull();
  });

  it('reads viewerCanPost on groups and lists, where only true counts', async () => {
    expect(parseGroup(group)?.viewerCanPost).toBe(true);
    expect(parseGroup({ ...group, viewerCanPost: false })?.viewerCanPost).toBe(false);
    expect(parseGroup({ ...group, viewerCanPost: 'yes' })?.viewerCanPost).toBe(false);
    const { viewerCanPost: _left, ...without } = group;
    expect(parseGroup(without)?.viewerCanPost).toBe(false);
    const { viewer: _viewer, description: _description, createdAt: _createdAt, ...summary } = group;
    const mine = answering(200, { items: [summary, { ...summary, id: 'g-2', viewerCanPost: false }], nextCursor: null });
    const result = await listMyGroups(mine.api);
    expect(result.ok && result.data).toMatchObject({ items: [{ viewerCanPost: true }, { viewerCanPost: false }], nextCursor: null });
    expect(sent(mine.fetch)).toMatchObject({ method: 'GET', url: '/groups?scope=mine' });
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

  it("reads a post's attachments, link preview, poll, reactions and counts", () => {
    const full: Post = post('p-1', {
      body: 'Which one?',
      attachments: [
        {
          id: 'm-1',
          kind: 'image',
          name: 'plan.png',
          contentType: 'image/png',
          size: 2048,
          width: 800,
          height: 600,
          animated: false,
          placeholder: 'YJqGPQw7sFlslqhFafSE+Q6oJ1h2iHB2Rw',
          altText: 'The floor plan',
          urls: { full: '/api/v1/media/m-1/full', large: '/api/v1/media/m-1/large', thumb: '/api/v1/media/m-1/thumb' },
        },
      ],
      linkPreview: { url: 'https://example.com/a', title: 'A', description: null, siteName: 'Example', image: null },
      poll: {
        options: [
          { id: 'o-1', text: 'Left', voteCount: 2 },
          { id: 'o-2', text: 'Right', voteCount: 1 },
        ],
        multipleChoice: false,
        closesAt: '2027-01-02T09:00:00Z',
        closedAt: null,
        voterCount: 3,
        viewerVotes: ['o-2'],
        viewer: { canVote: true, canClose: false },
      },
      reactions: { ...noReactionsFixture(), counts: { ...noReactionsFixture().counts, like: 2, thanks: 1 }, total: 3, viewerReaction: 'like', recent: [face(1), face(2)] },
      commentCount: 4,
      seenCount: 9,
      recentlySeenBy: [face(3), face(4), face(5)],
      viewer: postViewer({ canComment: true, canReact: true, canSeeSeenBy: true }),
    });
    expect(parsePost(full)).toEqual(full);
  });

  it("reads a post's faces, dropping malformed people and keeping at most three", () => {
    const read = parsePost({
      ...post('p-1'),
      reactions: { ...noReactionsFixture(), total: 4, recent: [face(1), { id: 'x' }, face(2), face(3), face(4)] },
      recentlySeenBy: [null, face(5), face(6), face(7), face(8)],
    });
    expect(read?.reactions.recent).toEqual([face(1), face(2), face(3)]);
    expect(read?.recentlySeenBy).toEqual([face(5), face(6), face(7)]);
  });

  it('reads no faces from a server before them', () => {
    const { recentlySeenBy: _f, ...older } = post('p-1');
    const { recent: _r, ...reactions } = older.reactions;
    expect(parsePost({ ...older, reactions })).toEqual(post('p-1'));
    expect(parsePost({ ...post('p-1'), recentlySeenBy: 'nobody' })?.recentlySeenBy).toEqual([]);
  });

  it('reads a post from a server older than 0.0.4 as having none of its parts', () => {
    const {
      attachments: _a,
      linkPreview: _l,
      linkPreviewOff: _o,
      poll: _p,
      reactions: _r,
      commentCount: _c,
      seenCount: _s,
      recentlySeenBy: _f,
      ...older
    } = post('p-1');
    expect(parsePost(older)).toEqual(post('p-1'));
  });

  it('reads whether the author turned the link preview off, where anything but true is on', () => {
    expect(parsePost({ ...post('p-1'), linkPreviewOff: true })?.linkPreviewOff).toBe(true);
    expect(parsePost({ ...post('p-1'), linkPreviewOff: 'yes' })?.linkPreviewOff).toBe(false);
  });

  it("rejects posts whose attachments, poll or reactions are malformed, but only drops a preview it can't read", () => {
    expect(parsePost({ ...post('p-1'), attachments: null })).toBeUndefined();
    expect(parsePost({ ...post('p-1'), attachments: [{ id: 'm-1' }] })).toBeUndefined();
    expect(parsePost({ ...post('p-1'), poll: { options: 'Left, Right' } })).toBeUndefined();
    expect(parsePost({ ...post('p-1'), reactions: { counts: {}, total: 0, viewerReaction: null } })).toBeUndefined();
    expect(parsePost({ ...post('p-1'), linkPreview: { url: 'javascript:alert(1)' } })).toEqual(post('p-1'));
    expect(parsePost({ ...post('p-1'), commentCount: 'many', seenCount: -1 })).toMatchObject({ commentCount: 0, seenCount: 0 });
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
