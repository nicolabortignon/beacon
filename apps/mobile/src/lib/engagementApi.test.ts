import type { Comment, Poll, ReactionSummary, UserSummary } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import { createApiClient, type ApiFetch, type ApiResult } from './api';
import {
  closePoll,
  createComment,
  deleteComment,
  editComment,
  listComments,
  listReactors,
  listReplies,
  listSeenBy,
  listVoters,
  noReactions,
  parseComment,
  parseFaces,
  parsePoll,
  parsePostReactionSummary,
  parseReactionSummary,
  parseReactionType,
  removeReaction,
  reportPostViews,
  setReaction,
  votePoll,
  withdrawVote,
} from './engagementApi';
import { noReactionsFixture } from '../test/fixtures';

const BASE = 'https://beacon.example.com';
const ada: UserSummary = { id: '01890a5d-ac96-774b-bcce-b302099a8057', displayName: 'Ada Lovelace', jobTitle: 'Engineer', department: null, photo: null };

const reactions: ReactionSummary = {
  counts: { like: 3, love: 1, celebrate: 0, thanks: 2, insightful: 0, funny: 0, sad: 0 },
  total: 6,
  viewerReaction: 'thanks',
};

const poll: Poll = {
  options: [
    { id: 'o-1', text: 'Tuesday', voteCount: 4 },
    { id: 'o-2', text: 'Thursday', voteCount: 2 },
  ],
  multipleChoice: true,
  closesAt: '2027-01-08T12:00:00Z',
  closedAt: null,
  voterCount: 5,
  viewerVotes: ['o-1', 'o-2'],
  viewer: { canVote: true, canClose: true },
};

const comment = (id: string, overrides: Partial<Comment> = {}): Comment => ({
  id,
  postId: 'p-1',
  parentId: null,
  author: ada,
  body: 'Nice one',
  createdAt: '2027-01-01T09:00:00Z',
  editedAt: null,
  replyCount: 0,
  reactions,
  viewer: { canEdit: true, canDelete: true, canReply: true, canReact: true },
  removedByModerator: false,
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

describe('reactions', () => {
  it('reads a summary exactly as the contract describes it', () => {
    expect(parseReactionSummary(reactions)).toEqual(reactions);
    expect(parseReactionSummary(noReactionsFixture())).toEqual(noReactionsFixture());
    expect(noReactions()).toEqual(noReactionsFixture());
  });

  it('knows the seven reactions and nothing else', () => {
    for (const type of ['like', 'love', 'celebrate', 'thanks', 'insightful', 'funny', 'sad']) {
      expect(parseReactionType(type)).toBe(type);
    }
    expect(parseReactionType('wow')).toBeUndefined();
    expect(parseReactionType(1)).toBeUndefined();
  });

  it("reads the person's reaction from a newer server as none of theirs", () => {
    expect(parseReactionSummary({ ...reactions, viewerReaction: 'wow' })?.viewerReaction).toBeNull();
  });

  it('rejects summaries with a missing, negative or fractional count, or a reaction that is not text', () => {
    const { sad: _sad, ...sixCounts } = reactions.counts;
    for (const malformed of [
      null,
      [],
      { ...reactions, counts: null },
      { ...reactions, counts: sixCounts },
      { ...reactions, counts: { ...reactions.counts, like: -1 } },
      { ...reactions, counts: { ...reactions.counts, love: 1.5 } },
      { ...reactions, counts: { ...reactions.counts, thanks: '2' } },
      { ...reactions, total: undefined },
      { ...reactions, viewerReaction: 7 },
      { counts: reactions.counts, total: 6 },
    ]) {
      expect(parseReactionSummary(malformed), JSON.stringify(malformed)).toBeUndefined();
    }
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
});

describe('a post’s faces', () => {
  const bea: UserSummary = { ...ada, id: '01890a5d-ac96-774b-bcce-b302099a8058', displayName: 'Bea' };
  const cy: UserSummary = { ...ada, id: '01890a5d-ac96-774b-bcce-b302099a8059', displayName: 'Cy', photo: { thumb: '/api/v1/media/0192f1e4-7c3a-7d2e-9b10-3f6e8a1c2d4b/thumb', large: '/api/v1/media/0192f1e4-7c3a-7d2e-9b10-3f6e8a1c2d4b/large' } };
  const dee: UserSummary = { ...ada, id: '01890a5d-ac96-774b-bcce-b302099a805a', displayName: 'Dee' };

  it('reads a post’s reactions with its last reactors, in order', () => {
    expect(parsePostReactionSummary({ ...reactions, recent: [cy, bea, ada] })).toEqual({ ...reactions, recent: [cy, bea, ada] });
  });

  it('reads no faces from a server before them, or from anything but a list', () => {
    expect(parsePostReactionSummary(reactions)).toEqual({ ...reactions, recent: [] });
    expect(parsePostReactionSummary({ ...reactions, recent: null })).toEqual({ ...reactions, recent: [] });
    expect(parseFaces(undefined)).toEqual([]);
    expect(parseFaces({ 0: ada })).toEqual([]);
  });

  it('drops malformed people and keeps at most three', () => {
    expect(parseFaces([{ id: 'x' }, ada, 7, bea])).toEqual([ada, bea]);
    expect(parseFaces([dee, cy, bea, ada])).toEqual([dee, cy, bea]);
  });

  it('is malformed when its counts are', () => {
    expect(parsePostReactionSummary({ total: 1, recent: [ada] })).toBeUndefined();
  });
});

describe('polls', () => {
  it('reads a poll exactly as the contract describes it', () => {
    expect(parsePoll(poll)).toEqual(poll);
    const closed: Poll = { ...poll, multipleChoice: false, closesAt: null, closedAt: '2027-01-01T10:00:00Z', viewerVotes: [], viewer: { canVote: false, canClose: false } };
    expect(parsePoll(closed)).toEqual(closed);
  });

  it('offers nothing the server did not allow: missing or non-true flags are false', () => {
    expect(parsePoll({ ...poll, multipleChoice: 'yes', viewer: { canVote: 1, canClose: true } })).toMatchObject({
      multipleChoice: false,
      viewer: { canVote: false, canClose: true },
    });
    expect(parsePoll({ ...poll, viewer: undefined })?.viewer).toEqual({ canVote: false, canClose: false });
  });

  it('rejects polls with malformed options, votes for other options, or unreadable times and counts', () => {
    for (const malformed of [
      null,
      'Tuesday or Thursday',
      { ...poll, options: null },
      { ...poll, options: [...poll.options, { id: 'o-3', text: 'Friday' }] },
      { ...poll, options: [{ id: 5, text: 'Tuesday', voteCount: 0 }] },
      { ...poll, viewerVotes: ['o-9'] },
      { ...poll, viewerVotes: 'o-1' },
      { ...poll, closesAt: 1767268800 },
      { ...poll, closedAt: false },
      { ...poll, voterCount: -2 },
    ]) {
      expect(parsePoll(malformed), JSON.stringify(malformed)).toBeUndefined();
    }
  });
});

describe('comments', () => {
  it('reads a comment exactly as the contract describes it', () => {
    expect(parseComment(comment('c-1'))).toEqual(comment('c-1'));
    const reply = comment('c-2', { parentId: 'c-1', editedAt: '2027-01-01T11:00:00Z' });
    expect(parseComment(reply)).toEqual(reply);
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

  it('reads missing reactions as none, and rejects malformed ones as posts do', () => {
    const { reactions: _reactions, ...withoutReactions } = comment('c-1');
    expect(parseComment(withoutReactions)?.reactions).toEqual(noReactionsFixture());
    expect(parseComment({ ...comment('c-1'), reactions: { ...reactions, total: -1 } })).toBeUndefined();
  });

  it('reads a comment a moderator removed as its tombstone, and a missing flag as not removed', () => {
    const tombstone = comment('c-1', { body: '', replyCount: 2, removedByModerator: true });
    expect(parseComment(tombstone)).toEqual(tombstone);
    const { removedByModerator: _removed, ...older } = comment('c-1');
    expect(parseComment(older)?.removedByModerator).toBe(false);
  });

  it('counts no replies on a reply', () => {
    expect(parseComment(comment('c-2', { parentId: 'c-1', replyCount: 4 }))?.replyCount).toBe(0);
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
    ['react to a post', (api) => setReaction(api, { kind: 'post', id: 'p-1' }, 'love'), reactions, { method: 'PUT', url: '/posts/p-1/reaction', body: { type: 'love' } }],
    ['remove a post reaction', (api) => removeReaction(api, { kind: 'post', id: 'p-1' }), reactions, { method: 'DELETE', url: '/posts/p-1/reaction' }],
    [
      'react to a comment',
      (api) => setReaction(api, { kind: 'comment', id: 'c-1' }, 'thanks'),
      reactions,
      { method: 'PUT', url: '/comments/c-1/reaction', body: { type: 'thanks' } },
    ],
    ['remove a comment reaction', (api) => removeReaction(api, { kind: 'comment', id: 'c-1' }), reactions, { method: 'DELETE', url: '/comments/c-1/reaction' }],
    ['who reacted to a post', (api) => listReactors(api, { kind: 'post', id: 'p-1' }, {}), page, { method: 'GET', url: '/posts/p-1/reactions?limit=30' }],
    [
      'who reacted with one type, next page',
      (api) => listReactors(api, { kind: 'comment', id: 'c-1' }, { type: 'funny', cursor: 'n-2' }),
      page,
      { method: 'GET', url: '/comments/c-1/reactions?type=funny&cursor=n-2&limit=30' },
    ],
    ['report views', (api) => reportPostViews(api, ['p-1', 'p-2']), undefined, { method: 'POST', url: '/post-views', body: { postIds: ['p-1', 'p-2'] } }],
    ['seen by', (api) => listSeenBy(api, 'p-1', {}), { ...page, total: 0 }, { method: 'GET', url: '/posts/p-1/seen-by?limit=30' }],
    ['vote', (api) => votePoll(api, 'p-1', ['o-1', 'o-2']), poll, { method: 'PUT', url: '/posts/p-1/poll/votes', body: { optionIds: ['o-1', 'o-2'] } }],
    ['withdraw a vote', (api) => withdrawVote(api, 'p-1'), poll, { method: 'DELETE', url: '/posts/p-1/poll/votes' }],
    ['close a poll', (api) => closePoll(api, 'p-1'), poll, { method: 'POST', url: '/posts/p-1/poll/close' }],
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

    expect(await votePoll(answering(200, poll).api, 'p-1', ['o-1'])).toEqual({ ok: true, data: poll });
    const postReactions = { ...reactions, recent: [ada] };
    expect(await setReaction(answering(200, postReactions).api, { kind: 'post', id: 'p-1' }, 'thanks')).toEqual({ ok: true, data: postReactions });
    expect(await removeReaction(answering(200, postReactions).api, { kind: 'post', id: 'p-1' })).toEqual({ ok: true, data: postReactions });
    // A comment's reactions have no faces, whatever the answer holds.
    expect(await setReaction(answering(200, postReactions).api, { kind: 'comment', id: 'c-1' }, 'thanks')).toEqual({ ok: true, data: reactions });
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
