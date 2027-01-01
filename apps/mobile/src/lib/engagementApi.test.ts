import type { Comment, Poll, ReactionSummary, UserSummary } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import { createApiClient, type ApiFetch, type ApiResult } from './api';
import {
  closePoll,
  createComment,
  deleteComment,
  editComment,
  emptyReactionSummary,
  listComments,
  listReactors,
  listReplies,
  listSeenBy,
  listVoters,
  parseComment,
  parsePoll,
  parseReactionSummary,
  removeReaction,
  reportPostViews,
  setReaction,
  votePoll,
  withdrawVote,
} from './engagementApi';

const BASE = 'https://beacon.example.com';
const ada: UserSummary = { id: '01890a5d-ac96-774b-bcce-b302099a8057', displayName: 'Ada Lovelace', jobTitle: 'Engineer', department: null };

const summary = (overrides: Partial<ReactionSummary> = {}): ReactionSummary => ({
  counts: { like: 2, love: 1, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0 },
  total: 3,
  viewerReaction: 'like',
  ...overrides,
});

const comment = (id: string, overrides: Partial<Comment> = {}): Comment => ({
  id,
  postId: 'p-1',
  parentId: null,
  author: ada,
  body: 'Nice one',
  createdAt: '2027-01-01T09:00:00Z',
  editedAt: null,
  replyCount: 0,
  reactions: summary(),
  viewer: { canEdit: true, canDelete: true, canReply: true, canReact: true },
  ...overrides,
});

const poll = (overrides: Partial<Poll> = {}): Poll => ({
  options: [
    { id: 'o-1', text: 'Tea', voteCount: 3 },
    { id: 'o-2', text: 'Coffee', voteCount: 1 },
  ],
  multipleChoice: false,
  closesAt: '2027-01-03T09:00:00Z',
  closedAt: null,
  voterCount: 4,
  viewerVotes: ['o-1'],
  viewer: { canVote: true, canClose: false },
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
  const page = { items: [], nextCursor: null };
  const cases: [string, (api: ReturnType<typeof answering>['api']) => Promise<ApiResult<unknown>>, unknown, { method: string; url: string; body?: unknown }][] = [
    ['comments, newest page', (api) => listComments(api, 'p-1', {}), { items: [], olderCursor: null, total: 0 }, { method: 'GET', url: '/posts/p-1/comments?limit=20' }],
    [
      'earlier comments',
      (api) => listComments(api, 'p-1', { before: 'c-older' }),
      { items: [], olderCursor: null, total: 0 },
      { method: 'GET', url: '/posts/p-1/comments?before=c-older&limit=20' },
    ],
    ['replies', (api) => listReplies(api, 'c-1', {}), page, { method: 'GET', url: '/comments/c-1/replies?limit=20' }],
    ['more replies', (api) => listReplies(api, 'c-1', { cursor: 'r-2' }), page, { method: 'GET', url: '/comments/c-1/replies?cursor=r-2&limit=20' }],
    [
      'a top-level comment',
      (api) => createComment(api, 'p-1', { body: 'Hi' }),
      comment('c-1'),
      { method: 'POST', url: '/posts/p-1/comments', body: { body: 'Hi', parentId: null } },
    ],
    [
      'a reply',
      (api) => createComment(api, 'p-1', { body: 'Hi', parentId: 'c-1' }),
      comment('c-2', { parentId: 'c-1' }),
      { method: 'POST', url: '/posts/p-1/comments', body: { body: 'Hi', parentId: 'c-1' } },
    ],
    ['edit a comment', (api) => editComment(api, 'c-1', 'Better'), comment('c-1'), { method: 'PATCH', url: '/comments/c-1', body: { body: 'Better' } }],
    ['delete a comment', (api) => deleteComment(api, 'c-1'), undefined, { method: 'DELETE', url: '/comments/c-1' }],
    ['react to a post', (api) => setReaction(api, { kind: 'post', id: 'p-1' }, 'love'), summary(), { method: 'PUT', url: '/posts/p-1/reaction', body: { type: 'love' } }],
    ['remove a post reaction', (api) => removeReaction(api, { kind: 'post', id: 'p-1' }), summary(), { method: 'DELETE', url: '/posts/p-1/reaction' }],
    [
      'react to a comment',
      (api) => setReaction(api, { kind: 'comment', id: 'c-1' }, 'thanks'),
      summary(),
      { method: 'PUT', url: '/comments/c-1/reaction', body: { type: 'thanks' } },
    ],
    ['remove a comment reaction', (api) => removeReaction(api, { kind: 'comment', id: 'c-1' }), summary(), { method: 'DELETE', url: '/comments/c-1/reaction' }],
    ['who reacted to a post', (api) => listReactors(api, { kind: 'post', id: 'p-1' }, {}), page, { method: 'GET', url: '/posts/p-1/reactions?limit=30' }],
    [
      'who reacted with one type, next page',
      (api) => listReactors(api, { kind: 'comment', id: 'c-1' }, { type: 'funny', cursor: 'n-2' }),
      page,
      { method: 'GET', url: '/comments/c-1/reactions?type=funny&cursor=n-2&limit=30' },
    ],
    ['report views', (api) => reportPostViews(api, ['p-1', 'p-2']), undefined, { method: 'POST', url: '/post-views', body: { postIds: ['p-1', 'p-2'] } }],
    ['seen by', (api) => listSeenBy(api, 'p-1', {}), { ...page, total: 0 }, { method: 'GET', url: '/posts/p-1/seen-by?limit=30' }],
    ['vote', (api) => votePoll(api, 'p-1', ['o-1', 'o-2']), poll(), { method: 'PUT', url: '/posts/p-1/poll/votes', body: { optionIds: ['o-1', 'o-2'] } }],
    ['withdraw a vote', (api) => withdrawVote(api, 'p-1'), poll(), { method: 'DELETE', url: '/posts/p-1/poll/votes' }],
    ['close a poll', (api) => closePoll(api, 'p-1'), poll(), { method: 'POST', url: '/posts/p-1/poll/close' }],
    [
      'voters for an option',
      (api) => listVoters(api, 'p-1', 'o-1', { cursor: 'v-2' }),
      page,
      { method: 'GET', url: '/posts/p-1/poll/options/o-1/voters?cursor=v-2&limit=30' },
    ],
  ];

  it.each(cases)('%s', async (_name, call, answer, expected) => {
    const { fetch, api } = answering(200, answer);
    const result = await call(api);
    expect(result.ok).toBe(true);
    expect(sent(fetch)).toEqual({ body: undefined, ...expected });
  });

  it('encodes IDs in paths', async () => {
    const { fetch, api } = answering(200, { items: [], nextCursor: null });
    await listVoters(api, 'p/1', 'o 1', {});
    expect(sent(fetch).url).toBe('/posts/p%2F1/poll/options/o%201/voters?limit=30');
  });

  it("sends the comment's Idempotency-Key, and none when there isn't one", async () => {
    const first = answering(201, comment('c-1'));
    expect(await createComment(first.api, 'p-1', { body: 'Hi' }, 'key-1')).toEqual({ ok: true, data: comment('c-1') });
    expect(first.fetch.mock.calls[0]![1].headers['Idempotency-Key']).toBe('key-1');

    const second = answering(201, comment('c-2'));
    await createComment(second.api, 'p-1', { body: 'Hi' });
    expect(second.fetch.mock.calls[0]![1].headers).not.toHaveProperty('Idempotency-Key');
  });

  it('reads the pages, summaries and polls that come back', async () => {
    const comments = answering(200, { items: [comment('c-1'), comment('c-2')], olderCursor: 'c-0', total: 7 });
    expect(await listComments(comments.api, 'p-1', {})).toEqual({ ok: true, data: { items: [comment('c-1'), comment('c-2')], olderCursor: 'c-0', total: 7 } });

    const reactors = answering(200, { items: [{ user: ada, type: 'love', reactedAt: '2027-01-01T10:00:00Z' }], nextCursor: 'n-2' });
    expect(await listReactors(reactors.api, { kind: 'post', id: 'p-1' }, {})).toEqual({
      ok: true,
      data: { items: [{ user: ada, type: 'love', reactedAt: '2027-01-01T10:00:00Z' }], nextCursor: 'n-2' },
    });

    const seen = answering(200, { items: [{ user: ada, seenAt: '2027-01-01T10:00:00Z' }], nextCursor: null, total: 12 });
    expect(await listSeenBy(seen.api, 'p-1', {})).toEqual({ ok: true, data: { items: [{ user: ada, seenAt: '2027-01-01T10:00:00Z' }], nextCursor: null, total: 12 } });

    const voters = answering(200, { items: [{ user: ada, votedAt: '2027-01-01T10:00:00Z' }], nextCursor: null });
    expect(await listVoters(voters.api, 'p-1', 'o-1', {})).toEqual({ ok: true, data: { items: [{ user: ada, votedAt: '2027-01-01T10:00:00Z' }], nextCursor: null } });

    const voted = answering(200, poll());
    expect(await votePoll(voted.api, 'p-1', ['o-1'])).toEqual({ ok: true, data: poll() });

    const reacted = answering(200, summary({ viewerReaction: 'love' }));
    expect(await setReaction(reacted.api, { kind: 'post', id: 'p-1' }, 'love')).toEqual({ ok: true, data: summary({ viewerReaction: 'love' }) });
  });

  it('treats answers that are not what the endpoint returns as unexpected', async () => {
    expect((await listComments(answering(200, { items: [], olderCursor: 5 }).api, 'p-1', {})).ok).toBe(false);
    expect((await listComments(answering(200, { olderCursor: null, total: 0 }).api, 'p-1', {})).ok).toBe(false);
    expect(await setReaction(answering(200, { total: 1 }).api, { kind: 'post', id: 'p-1' }, 'like')).toEqual({
      ok: false,
      error: { kind: 'invalid-response', status: 200 },
    });
    expect((await votePoll(answering(200, []).api, 'p-1', ['o-1'])).ok).toBe(false);
    expect((await listSeenBy(answering(200, { items: [], nextCursor: 5 }).api, 'p-1', {})).ok).toBe(false);
    expect((await createComment(answering(201, { id: 'c-1' }).api, 'p-1', { body: 'Hi' })).ok).toBe(false);
  });
});

describe('parsing reactions', () => {
  it('reads a summary exactly as the contract describes it', () => {
    expect(parseReactionSummary(summary())).toEqual(summary());
  });

  it('counts every type, with types the server left out as zero and ones from a newer server ignored', () => {
    expect(parseReactionSummary({ counts: { love: 4, wow: 9 }, total: 4, viewerReaction: null })).toEqual({
      counts: { like: 0, love: 4, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0 },
      total: 4,
      viewerReaction: null,
    });
  });

  it('keeps a total that counts reactions the app does not know, but never one below what it counts itself', () => {
    expect(parseReactionSummary({ counts: { like: 2 }, total: 5, viewerReaction: null })?.total).toBe(5);
    expect(parseReactionSummary({ counts: { like: 2, sad: 1 }, total: 1, viewerReaction: null })?.total).toBe(3);
    expect(parseReactionSummary({ counts: { like: 2, sad: 1 }, viewerReaction: null })?.total).toBe(3);
  });

  it('reads negative, fractional or missing counts as whole numbers from zero', () => {
    expect(parseReactionSummary({ counts: { like: -3, love: 2.7, celebrate: 'x' }, total: 2, viewerReaction: null })?.counts).toMatchObject({ like: 0, love: 2, celebrate: 0 });
  });

  it("reads the person's own reaction, and one the app doesn't know as none", () => {
    expect(parseReactionSummary({ counts: {}, total: 0, viewerReaction: 'sad' })?.viewerReaction).toBe('sad');
    expect(parseReactionSummary({ counts: {}, total: 0, viewerReaction: 'wow' })?.viewerReaction).toBeNull();
    expect(parseReactionSummary({ counts: {}, total: 0 })?.viewerReaction).toBeNull();
  });

  it('rejects a summary without counts', () => {
    expect(parseReactionSummary(undefined)).toBeUndefined();
    expect(parseReactionSummary({ total: 0, viewerReaction: null })).toBeUndefined();
    expect(parseReactionSummary({ counts: [], total: 0 })).toBeUndefined();
  });

  it('drops people whose reaction the app cannot show, and keeps the rest', async () => {
    const { api } = answering(200, {
      items: [
        { user: ada, type: 'wow', reactedAt: '2027-01-01T10:00:00Z' },
        { user: { id: 'x' }, type: 'like', reactedAt: '2027-01-01T10:00:00Z' },
        { user: ada, type: 'like', reactedAt: '2027-01-01T10:00:00Z' },
      ],
      nextCursor: null,
    });
    const result = await listReactors(api, { kind: 'post', id: 'p-1' }, {});
    expect(result.ok && result.data.items.map((item) => item.type)).toEqual(['like']);
  });

  it('starts from an empty summary with every type at zero', () => {
    expect(emptyReactionSummary()).toEqual({ counts: { like: 0, love: 0, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0 }, total: 0, viewerReaction: null });
  });
});

describe('parsing comments', () => {
  it('reads a comment exactly as the contract describes it', () => {
    expect(parseComment(comment('c-1'))).toEqual(comment('c-1'));
    expect(parseComment(comment('c-2', { parentId: 'c-1', editedAt: '2027-01-01T11:00:00Z' }))).toEqual(
      comment('c-2', { parentId: 'c-1', editedAt: '2027-01-01T11:00:00Z' }),
    );
  });

  it('offers nothing the server did not allow: missing or non-true viewer flags are false', () => {
    expect(parseComment({ ...comment('c-1'), viewer: { canEdit: 'yes', canDelete: 1, canReply: true } })?.viewer).toEqual({
      canEdit: false,
      canDelete: false,
      canReply: true,
      canReact: false,
    });
    expect(parseComment({ ...comment('c-1'), viewer: undefined })?.viewer).toEqual({ canEdit: false, canDelete: false, canReply: false, canReact: false });
  });

  it('shows a comment whose reactions are unreadable with none', () => {
    expect(parseComment({ ...comment('c-1'), reactions: 'lots' })?.reactions).toEqual(emptyReactionSummary());
  });

  it('rejects comments without the fields screens rely on', () => {
    expect(parseComment({ ...comment('c-1'), author: null })).toBeUndefined();
    expect(parseComment({ ...comment('c-1'), body: 5 })).toBeUndefined();
    expect(parseComment({ ...comment('c-1'), id: undefined })).toBeUndefined();
    expect(parseComment({ ...comment('c-1'), parentId: 7 })).toBeUndefined();
    expect(parseComment({ ...comment('c-1'), editedAt: false })).toBeUndefined();
  });

  it('drops malformed comments but keeps the rest of the page', async () => {
    const { api } = answering(200, { items: [comment('c-1'), { id: 'broken' }, comment('c-3')], nextCursor: null });
    const result = await listReplies(api, 'c-0', {});
    expect(result.ok && result.data.items.map((item) => item.id)).toEqual(['c-1', 'c-3']);
  });
});

describe('parsing polls', () => {
  it('reads a poll exactly as the contract describes it', () => {
    expect(parsePoll(poll())).toEqual(poll());
  });

  it("keeps only the person's votes for options the poll has", () => {
    expect(parsePoll(poll({ viewerVotes: ['o-2', 'o-9', 5 as unknown as string] }))?.viewerVotes).toEqual(['o-2']);
  });

  it('offers nothing the server did not allow, and reads anything but true as single choice', () => {
    expect(parsePoll({ ...poll(), viewer: { canVote: 'true', canClose: true } })?.viewer).toEqual({ canVote: false, canClose: true });
    expect(parsePoll({ ...poll(), multipleChoice: 'yes' })?.multipleChoice).toBe(false);
  });

  it('rejects polls without options or with malformed times', () => {
    expect(parsePoll({ ...poll(), options: undefined })).toBeUndefined();
    expect(parsePoll({ ...poll(), closesAt: 12 })).toBeUndefined();
    expect(parsePoll({ ...poll(), closedAt: {} })).toBeUndefined();
  });

  it('drops malformed options', () => {
    expect(parsePoll({ ...poll(), options: [{ id: 'o-1', text: 'Tea', voteCount: 2 }, { id: 'o-2' }] })?.options).toEqual([{ id: 'o-1', text: 'Tea', voteCount: 2 }]);
  });
});
