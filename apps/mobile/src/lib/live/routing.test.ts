// The live routing against a real @beacon/realtime client over a fake socket: each event's effect on
// the screens' signals, the stores and the network. Timers are fake, and spreading waits nothing
// (random() is 0), so each test runs the waits when it chooses to.

import type { Post, UserSummary } from '@beacon/core';
import type { ReactionsChangedData } from '@beacon/realtime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeRealtimeClient } from '../../test/fakeRealtime';
import { postPlaceholders, postViewer } from '../../test/fixtures';
import { createApiClient, type ApiFetch } from '../api';
import { createOwnSettings } from '../postSettings';
import { createLocalChanges, localChangeKeys } from './localChanges';
import { LIVE_REFETCH_SPREAD_MS, routeLiveEvents, type LiveAnnouncements } from './routing';
import { createLiveSignals, createPostHolders, type LiveSignal } from './signals';

const ORIGIN = 'https://beacon.example.com';
const READER = 'u-reader';
const counts = { like: 1, love: 0, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0 };

const person = (n: number): UserSummary => ({ id: `u-${n}`, displayName: `Person ${n}`, jobTitle: null, department: null, photo: null });

const post = (id: string): Post => ({
  id,
  group: { id: 'g-1', name: 'Design', privacy: 'open' },
  author: { id: 'u-1', displayName: 'Ada Lovelace', jobTitle: null, department: null, photo: null },
  body: 'Edited',
  createdAt: '2027-01-01T09:00:00Z',
  editedAt: '2027-01-01T10:00:00Z',
  pinned: false,
  ...postPlaceholders(),
  viewer: postViewer(),
});

interface Request {
  readonly path: string;
  answer(status: number, body: unknown): Promise<void>;
}

function setup(options: { random?: () => number; announcements?: LiveAnnouncements | null } = {}) {
  const requests: Request[] = [];
  const fetch: ApiFetch = (url) =>
    new Promise((resolve) => {
      requests.push({
        path: url.slice(ORIGIN.length),
        answer: async (status, body) => {
          resolve({ status, headers: { get: () => null }, text: async () => JSON.stringify(body) });
          // Lets the answer reach the routing.
          await vi.advanceTimersByTimeAsync(0);
        },
      });
    });
  const api = createApiClient({ baseUrl: ORIGIN, token: 'tok', fetch });
  const { client, socket } = fakeRealtimeClient();
  const signals = createLiveSignals();
  const received: LiveSignal[] = [];
  signals.subscribe((signal) => received.push(signal));
  const holders = createPostHolders();
  const changes = createLocalChanges();
  const ownSettings = createOwnSettings();
  const notifications = { invalidate: vi.fn() };
  const announcements = options.announcements === undefined ? { invalidate: vi.fn(), isAcknowledging: vi.fn(() => false) } : options.announcements;
  const stop = routeLiveEvents(client, {
    api,
    readerId: READER,
    signals,
    holders,
    changes,
    ownSettings,
    notifications,
    announcements,
    random: options.random ?? (() => 0),
  });
  const waits = () => vi.advanceTimersByTimeAsync(0);
  return { socket, received, holders, changes, ownSettings, notifications, announcements, requests, stop, waits, of: (type: LiveSignal['type']) => received.filter((signal) => signal.type === type) };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('new posts', () => {
  it('has the home feed, the group’s feed and hashtag feeds look, once for a burst', async () => {
    const live = setup();
    live.socket().send('post.created', { postId: 'p-1', groupId: 'g-1', authorId: 'u-1' });
    live.socket().send('post.created', { postId: 'p-2', groupId: 'g-1', authorId: 'u-2' });
    expect(live.of('new-posts')).toEqual([]);
    await live.waits();
    expect(live.of('new-posts')).toEqual([
      { type: 'new-posts', feed: { kind: 'home' } },
      { type: 'new-posts', feed: { kind: 'group', groupId: 'g-1' } },
      { type: 'new-posts', feed: { kind: 'hashtag' } },
    ]);
  });

  it('spreads the look over up to ten seconds', async () => {
    const live = setup({ random: () => 0.5 });
    live.socket().send('post.created', { postId: 'p-1', groupId: 'g-1', authorId: 'u-1' });
    await vi.advanceTimersByTimeAsync(LIVE_REFETCH_SPREAD_MS.newPosts / 2 - 1);
    expect(live.of('new-posts')).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(live.of('new-posts')).toHaveLength(3);
  });

  it('leaves the reader’s own posts alone', async () => {
    const live = setup();
    live.socket().send('post.created', { postId: 'p-1', groupId: 'g-1', authorId: READER });
    await live.waits();
    expect(live.received).toEqual([]);
  });

  it('leaves the home feed alone for groups the reader isn’t in, once it knows their groups', async () => {
    const live = setup();
    live.socket().send('post.created', { postId: 'p-1', groupId: 'g-other', authorId: 'u-1' });
    // Not known yet: the home feed looks, and the reader's groups are fetched, once.
    const [groups] = live.requests;
    expect(groups?.path).toBe('/api/v1/groups?scope=mine');
    await groups?.answer(200, { items: [{ id: 'g-1', name: 'Design', privacy: 'open', isCompany: false, memberCount: 3, viewerRole: 'member', archivedAt: null }], nextCursor: null });
    await live.waits();
    live.received.length = 0;

    live.socket().send('post.created', { postId: 'p-2', groupId: 'g-other', authorId: 'u-1' });
    await live.waits();
    expect(live.of('new-posts').map((signal) => signal.type === 'new-posts' && signal.feed.kind)).toEqual(['group', 'hashtag']);
    expect(live.requests).toHaveLength(1);

    // Joining it puts it in the home feed.
    live.received.length = 0;
    live.socket().send('membership.changed', { groupId: 'g-other', role: 'member' });
    live.socket().send('post.created', { postId: 'p-3', groupId: 'g-other', authorId: 'u-1' });
    await live.waits();
    expect(live.of('new-posts').map((signal) => signal.type === 'new-posts' && signal.feed.kind)).toEqual(['home', 'group', 'hashtag']);
  });

  it('keeps a membership that changed while the reader’s groups were loading', async () => {
    const live = setup();
    live.socket().send('post.created', { postId: 'p-1', groupId: 'g-new', authorId: 'u-1' });
    live.socket().send('membership.changed', { groupId: 'g-new', role: 'member' });
    // The listing was taken before they joined.
    await live.requests[0]?.answer(200, { items: [], nextCursor: null });
    await live.waits();
    live.received.length = 0;
    live.socket().send('post.created', { postId: 'p-2', groupId: 'g-new', authorId: 'u-1' });
    await live.waits();
    expect(live.of('new-posts').map((signal) => signal.type === 'new-posts' && signal.feed.kind)).toEqual(['home', 'group', 'hashtag']);
  });

  it('asks for the reader’s groups once, even when that fails, until the next resync', async () => {
    const live = setup();
    live.socket().send('post.created', { postId: 'p-1', groupId: 'g-1', authorId: 'u-1' });
    await live.requests[0]?.answer(500, {});
    live.socket().send('post.created', { postId: 'p-2', groupId: 'g-1', authorId: 'u-1' });
    await live.waits();
    expect(live.requests).toHaveLength(1);
    // Without them, the home feed looks for every new post.
    expect(live.of('new-posts').filter((signal) => signal.type === 'new-posts' && signal.feed.kind === 'home')).toHaveLength(2);
    live.socket().send('resync', {});
    live.socket().send('post.created', { postId: 'p-3', groupId: 'g-1', authorId: 'u-1' });
    expect(live.requests).toHaveLength(2);
  });
});


describe('posts', () => {
  it('fetches an edited post only when a screen holds it, once for a burst, and hands it over', async () => {
    const live = setup();
    live.socket().send('post.updated', { postId: 'p-1', groupId: 'g-1' });
    await live.waits();
    expect(live.requests).toEqual([]);

    live.holders.hold((postId) => (postId === 'p-1' ? post(postId) : undefined));
    live.socket().send('post.updated', { postId: 'p-1', groupId: 'g-1' });
    live.socket().send('post.updated', { postId: 'p-1', groupId: 'g-1' });
    await live.waits();
    expect(live.requests.map((request) => request.path)).toEqual(['/api/v1/posts/p-1']);
    await live.requests[0]?.answer(200, post('p-1'));
    expect(live.of('post-refreshed')).toEqual([{ type: 'post-refreshed', post: post('p-1') }]);
  });

  it('keeps counts that arrive while an edited post is on its way over its older copy', async () => {
    const live = setup();
    live.holders.hold((postId) => post(postId));
    live.socket().send('post.updated', { postId: 'p-1', groupId: 'g-1' });
    await live.waits();
    live.socket().send('seen.changed', { postId: 'p-1', groupId: 'g-1', seenCount: 9 });
    live.socket().send('seen.changed', { postId: 'p-2', groupId: 'g-1', seenCount: 4 });
    await live.requests[0]?.answer(200, post('p-1'));
    expect(live.of('post-refreshed')).toEqual([{ type: 'post-refreshed', post: { ...post('p-1'), seenCount: 9 } }]);
  });

  it('calls off an older fetch of the same edited post, so its copy can’t land last', async () => {
    const live = setup();
    live.holders.hold((postId) => post(postId));
    live.socket().send('post.updated', { postId: 'p-1', groupId: 'g-1' });
    await live.waits();
    live.socket().send('post.updated', { postId: 'p-1', groupId: 'g-1' });
    await live.waits();
    const [older, newer] = live.requests;
    await newer?.answer(200, { ...post('p-1'), body: 'Newer' });
    await older?.answer(200, { ...post('p-1'), body: 'Older' });
    expect(live.of('post-refreshed').map((signal) => signal.type === 'post-refreshed' && signal.post.body)).toEqual(['Newer']);
  });

  it('keeps the reader’s own settings, changed while an edited post was on its way, over its older copy', async () => {
    const live = setup();
    live.holders.hold((postId) => post(postId));
    live.socket().send('post.updated', { postId: 'p-1', groupId: 'g-1' });
    await live.waits();
    // The reader saves the post here meanwhile, and the server has it before the copy arrives.
    live.ownSettings.begin('p-1')();
    live.ownSettings.shown('p-1', { saved: true, following: false, muted: false });
    await live.requests[0]?.answer(200, post('p-1'));
    expect(live.of('post-refreshed')).toEqual([{ type: 'post-refreshed', post: { ...post('p-1'), viewer: postViewer({ saved: true }) } }]);
  });

  it('says nothing when the edited post can’t be fetched: its deletion takes it from there', async () => {
    const live = setup();
    live.holders.hold((postId) => post(postId));
    live.socket().send('post.updated', { postId: 'p-1', groupId: 'g-1' });
    await live.waits();
    await live.requests[0]?.answer(404, { code: 'not_found' });
    expect(live.of('post-refreshed')).toEqual([]);
  });

  it('takes a deleted post away at once', () => {
    const live = setup();
    live.socket().send('post.deleted', { postId: 'p-1', groupId: 'g-1' });
    expect(live.received).toEqual([{ type: 'post-deleted', postId: 'p-1' }]);
  });

  it('fetches a held post again when it’s seen, for its "Seen by" faces, where its reader may see who', async () => {
    const live = setup({ random: () => 0.5 });
    live.holders.hold((postId) => (postId === 'p-1' ? { ...post(postId), viewer: postViewer({ canSeeSeenBy: true }) } : undefined));
    live.socket().send('seen.changed', { postId: 'p-1', groupId: 'g-1', seenCount: 7 });
    live.socket().send('seen.changed', { postId: 'p-1', groupId: 'g-1', seenCount: 8 });
    // The count at once; the post, once for a burst, spread over up to five seconds.
    expect(live.of('post-counts')).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(LIVE_REFETCH_SPREAD_MS.content / 2 - 1);
    expect(live.requests).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(live.requests.map((request) => request.path)).toEqual(['/api/v1/posts/p-1']);
    const faced = { ...post('p-1'), seenCount: 8, recentlySeenBy: [person(2), person(1)], viewer: postViewer({ canSeeSeenBy: true }) };
    await live.requests[0]?.answer(200, faced);
    expect(live.of('post-refreshed')).toEqual([{ type: 'post-refreshed', post: faced }]);
  });

  it('only sets the seen count for posts whose reader may not see who, or that no screen holds', async () => {
    const live = setup();
    live.holders.hold((postId) => (postId === 'p-1' ? post(postId) : undefined));
    live.socket().send('seen.changed', { postId: 'p-1', groupId: 'g-1', seenCount: 7 });
    live.socket().send('seen.changed', { postId: 'p-2', groupId: 'g-1', seenCount: 3 });
    await live.waits();
    expect(live.requests).toEqual([]);
    expect(live.of('post-counts')).toHaveLength(2);
  });

  it('sets poll votes and seen counts in place', () => {
    const live = setup();
    const poll = { postId: 'p-1', groupId: 'g-1', options: [{ id: 'o-1', voteCount: 2 }], voterCount: 2, closedAt: null };
    live.socket().send('poll.changed', poll);
    live.socket().send('seen.changed', { postId: 'p-1', groupId: 'g-1', seenCount: 7 });
    expect(live.of('post-counts')).toEqual([
      { type: 'post-counts', postId: 'p-1', counts: { poll: { options: poll.options, voterCount: 2, closedAt: null } } },
      { type: 'post-counts', postId: 'p-1', counts: { seenCount: 7 } },
    ]);
  });
});

describe('comments', () => {
  const created = (commentId: string, parentId: string | null, commentCount: number, authorId = 'u-1') => ({
    commentId,
    postId: 'p-1',
    groupId: 'g-1',
    parentId,
    authorId,
    commentCount,
  });

  it('sets the comment count at once, and has an open thread look for a burst once', async () => {
    const live = setup();
    live.socket().send('comment.created', created('c-1', null, 1));
    live.socket().send('comment.created', created('c-2', 'c-1', 2, READER));
    expect(live.of('post-counts')).toEqual([
      { type: 'post-counts', postId: 'p-1', counts: { commentCount: 1 } },
      { type: 'post-counts', postId: 'p-1', counts: { commentCount: 2 } },
    ]);
    expect(live.of('comments-changed')).toEqual([]);
    await live.waits();
    expect(live.of('comments-changed')).toEqual([
      {
        type: 'comments-changed',
        postId: 'p-1',
        changes: [
          { commentId: 'c-1', parentId: null, mine: false },
          { commentId: 'c-2', parentId: 'c-1', mine: true },
        ],
      },
    ]);
  });

  it('has an open thread look for an edited comment wherever it is', async () => {
    const live = setup();
    live.socket().send('comment.updated', { commentId: 'c-1', postId: 'p-1', groupId: 'g-1' });
    await live.waits();
    expect(live.of('comments-changed')).toEqual([{ type: 'comments-changed', postId: 'p-1', changes: [{ commentId: 'c-1', parentId: undefined, mine: false }] }]);
  });

  it('leaves the count to the reader’s own comment on its way, then sets the last one', async () => {
    const live = setup();
    const end = live.changes.begin(localChangeKeys.comments('p-1'));
    live.socket().send('comment.created', created('c-1', null, 4));
    live.socket().send('comment.created', created('c-2', null, 5));
    expect(live.of('post-counts')).toEqual([]);
    end();
    await live.waits();
    expect(live.of('post-counts')).toEqual([{ type: 'post-counts', postId: 'p-1', counts: { commentCount: 5 } }]);
  });

  it('takes away a comment someone else deleted, and sets the count', () => {
    const live = setup();
    live.socket().send('comment.deleted', { commentId: 'c-1', postId: 'p-1', groupId: 'g-1', commentCount: 3, removedByModerator: false });
    expect(live.received).toEqual([
      { type: 'post-counts', postId: 'p-1', counts: { commentCount: 3 } },
      { type: 'comment-deleted', postId: 'p-1', commentId: 'c-1', removedByModerator: false },
    ]);
  });

  it('says when a moderator removed a comment, so it stays as its tombstone', () => {
    const live = setup();
    live.socket().send('comment.deleted', { commentId: 'c-1', postId: 'p-1', groupId: 'g-1', commentCount: 2, removedByModerator: true });
    expect(live.received).toEqual([
      { type: 'post-counts', postId: 'p-1', counts: { commentCount: 2 } },
      { type: 'comment-deleted', postId: 'p-1', commentId: 'c-1', removedByModerator: true },
    ]);
  });

  it('leaves a comment the reader is deleting here to them', async () => {
    const live = setup();
    const endDeleting = live.changes.begin(localChangeKeys.deletingComment('c-1'));
    const endCount = live.changes.begin(localChangeKeys.comments('p-1'));
    live.socket().send('comment.deleted', { commentId: 'c-1', postId: 'p-1', groupId: 'g-1', commentCount: 3, removedByModerator: false });
    expect(live.received).toEqual([]);
    endDeleting();
    endCount();
    await live.waits();
    expect(live.received).toEqual([{ type: 'post-counts', postId: 'p-1', counts: { commentCount: 3 } }]);
  });
});

describe('reactions', () => {
  it('sets a post’s or a comment’s counts in place', () => {
    const live = setup();
    live.socket().send('reactions.changed', { postId: 'p-1', commentId: null, groupId: 'g-1', counts, total: 1, recent: [] });
    live.socket().send('reactions.changed', { postId: 'p-1', commentId: 'c-1', groupId: 'g-1', counts, total: 1, recent: null });
    expect(live.received).toEqual([
      { type: 'post-counts', postId: 'p-1', counts: { reactions: { counts, total: 1, recent: [] } } },
      { type: 'comment-reactions', postId: 'p-1', commentId: 'c-1', counts, total: 1 },
    ]);
  });

  it('passes on a post’s last reactors, dropping malformed people, and none from an older server', () => {
    const live = setup();
    // As a server might send it, whatever the types say.
    const raw = (data: Record<string, unknown>) => data as unknown as ReactionsChangedData;
    live.socket().send('reactions.changed', raw({ postId: 'p-1', commentId: null, groupId: 'g-1', counts, total: 1, recent: [person(1), { id: 7 }, person(2)] }));
    // An older server's event has no faces: the post's stay as they are.
    live.socket().send('reactions.changed', raw({ postId: 'p-1', commentId: null, groupId: 'g-1', counts, total: 1 }));
    live.socket().send('reactions.changed', { postId: 'p-1', commentId: null, groupId: 'g-1', counts, total: 1, recent: null });
    expect(live.of('post-counts')).toEqual([
      { type: 'post-counts', postId: 'p-1', counts: { reactions: { counts, total: 1, recent: [person(1), person(2)] } } },
      { type: 'post-counts', postId: 'p-1', counts: { reactions: { counts, total: 1 } } },
      { type: 'post-counts', postId: 'p-1', counts: { reactions: { counts, total: 1 } } },
    ]);
  });

  it('leaves them to the reader’s own reaction on its way, then sets the last ones', async () => {
    const live = setup();
    const end = live.changes.begin(localChangeKeys.reaction('comment', 'c-1'));
    live.socket().send('reactions.changed', { postId: 'p-1', commentId: 'c-1', groupId: 'g-1', counts, total: 1, recent: null });
    live.socket().send('reactions.changed', { postId: 'p-1', commentId: 'c-1', groupId: 'g-1', counts: { ...counts, love: 1 }, total: 2, recent: null });
    // Another post's aren't held back.
    live.socket().send('reactions.changed', { postId: 'p-2', commentId: null, groupId: 'g-1', counts, total: 1, recent: [] });
    expect(live.received.map((signal) => signal.type)).toEqual(['post-counts']);
    end();
    await live.waits();
    expect(live.received.at(-1)).toEqual({ type: 'comment-reactions', postId: 'p-1', commentId: 'c-1', counts: { ...counts, love: 1 }, total: 2 });
  });
});

describe('the reader’s own events', () => {
  it('has the notifications checked once for a burst', async () => {
    const live = setup();
    live.socket().send('notification.created', { notificationId: 'n-1', kind: 'post_mention' });
    live.socket().send('notification.created', { notificationId: 'n-2', kind: 'comment_reply' });
    await live.waits();
    expect(live.notifications.invalidate).toHaveBeenCalledTimes(1);
  });

  it('gathers notifications for up to 200 ms', async () => {
    const live = setup({ random: () => 0.99 });
    live.socket().send('notification.created', { notificationId: 'n-1', kind: 'post_mention' });
    await vi.advanceTimersByTimeAsync(LIVE_REFETCH_SPREAD_MS.personal);
    expect(live.notifications.invalidate).toHaveBeenCalledTimes(1);
  });

  it('tells the screens about a membership that changed', async () => {
    const live = setup();
    live.socket().send('membership.changed', { groupId: 'g-1', role: null });
    await live.waits();
    expect(live.received).toEqual([{ type: 'membership-changed', groupId: 'g-1', role: null }]);
  });
});

describe('announcements', () => {
  it('has the pending announcements checked when one is published, ends or is acknowledged elsewhere', async () => {
    const live = setup();
    live.socket().send('announcement.published', { announcementId: 'a-1', postId: 'p-1', groupId: 'g-1' });
    live.socket().send('announcement.ended', { announcementId: 'a-2', postId: 'p-2', groupId: 'g-1', reason: 'ended' });
    await live.waits();
    expect(live.announcements?.invalidate).toHaveBeenCalledTimes(1);
    live.socket().send('announcement.acknowledged', { announcementId: 'a-1' });
    await live.waits();
    expect(live.announcements?.invalidate).toHaveBeenCalledTimes(2);
  });

  it('leaves the pending list alone while the reader is acknowledging one here', async () => {
    const announcements = { invalidate: vi.fn(), isAcknowledging: vi.fn(() => true) };
    const live = setup({ announcements });
    live.socket().send('announcement.acknowledged', { announcementId: 'a-1' });
    await live.waits();
    expect(announcements.invalidate).not.toHaveBeenCalled();
  });

  it('does without announcements when the app has none to keep', async () => {
    const live = setup({ announcements: null });
    live.socket().send('announcement.published', { announcementId: 'a-1', postId: 'p-1', groupId: 'g-1' });
    await live.waits();
    expect(live.received).toEqual([]);
  });
});

describe('resync', () => {
  it('has everything on screen looked at again', () => {
    const live = setup();
    live.socket().send('resync', {});
    expect(live.received).toEqual([{ type: 'resync' }]);
    expect(live.notifications.invalidate).toHaveBeenCalledTimes(1);
    expect(live.announcements?.invalidate).toHaveBeenCalledTimes(1);
  });
});

describe('stopping', () => {
  it('routes nothing more, and drops what was waiting', async () => {
    const live = setup();
    live.socket().send('notification.created', { notificationId: 'n-1', kind: 'post_mention' });
    live.stop();
    live.socket().send('post.deleted', { postId: 'p-1', groupId: 'g-1' });
    await live.waits();
    expect(live.received).toEqual([]);
    expect(live.notifications.invalidate).not.toHaveBeenCalled();
  });
});
