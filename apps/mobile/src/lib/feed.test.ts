import type { Post } from '@beacon/core';
import type { ApiError } from './api';
import { noReactionsFixture, postPlaceholders, postViewer } from '../test/fixtures';
import { describe, expect, it } from 'vitest';
import {
  canLoadMore,
  feedReducer,
  feedRows,
  hasUnseenPosts,
  initialFeedState,
  firstNewPostId,
  isNewer,
  newPostsNotice,
  pendingCount,
  pullToRefresh,
  refreshInPlace,
  seenMarkerToSend,
  unreadDividerIndex,
  type FeedAction,
  type FeedState,
} from './feed';

/** UUIDv7-shaped IDs that sort by `n`, like real post IDs sort by time. */
const pid = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;

const post = (n: number, overrides: Partial<Post> = {}): Post => ({
  id: pid(n),
  group: { id: 'g-1', name: 'Design', privacy: 'open' },
  author: { id: 'u-1', displayName: 'Ada Lovelace', jobTitle: null, department: null, photo: null },
  body: `Post ${n}`,
  createdAt: '2026-12-31T09:00:00Z',
  editedAt: null,
  pinned: false,
  ...postPlaceholders(),
  viewer: postViewer(),
  ...overrides,
});

const ids = (posts: readonly Post[]) => posts.map((p) => Number(p.id.slice(-12)));
const run = (actions: FeedAction[], from: FeedState = initialFeedState()) => actions.reduce(feedReducer, from);

/** Home feed: posts 10..6 loaded, more to come, marker at post 7. */
const homeLoaded = () =>
  run([
    { type: 'start', request: 'initial', requestId: 1 },
    { type: 'page', requestId: 1, page: { items: [post(10), post(9), post(8), post(7), post(6)], nextCursor: 'c2', seenPostId: pid(7) } },
  ]);

/** Group feed: post 3 pinned, posts 9..5 listed, more to come. */
const groupLoaded = () =>
  run(
    [
      { type: 'start', request: 'initial', requestId: 1 },
      {
        type: 'page',
        requestId: 1,
        page: { pinned: [post(3, { pinned: true })], items: [post(9), post(8), post(7), post(6), post(5)], nextCursor: 'c2' },
      },
    ],
    initialFeedState({ pinnedSection: true }),
  );

describe('paging', () => {
  it('loads the first page and the next, skipping posts already shown', () => {
    const state = run(
      [
        { type: 'start', request: 'load-more', requestId: 2 },
        { type: 'page', requestId: 2, page: { items: [post(6), post(5), post(4)], nextCursor: null, seenPostId: pid(10) } },
      ],
      homeLoaded(),
    );
    expect(ids(state.items)).toEqual([10, 9, 8, 7, 6, 5, 4]);
    expect(canLoadMore(state)).toBe(false);
  });

  it('ignores answers to earlier requests', () => {
    const refreshing = feedReducer(homeLoaded(), { type: 'start', request: 'refresh', requestId: 2 });
    expect(feedReducer(refreshing, { type: 'page', requestId: 1, page: { items: [], nextCursor: null } })).toBe(refreshing);
    expect(feedReducer(refreshing, { type: 'failed', requestId: 1, error: { kind: 'network' } })).toBe(refreshing);
  });

  it('does not ask for more while loading or at the end, but can retry a failed page', () => {
    const loadingMore = feedReducer(homeLoaded(), { type: 'start', request: 'load-more', requestId: 2 });
    expect(feedReducer(loadingMore, { type: 'start', request: 'load-more', requestId: 3 })).toBe(loadingMore);
    const failed = feedReducer(loadingMore, { type: 'failed', requestId: 2, error: { kind: 'timeout' } });
    expect(failed.items).toHaveLength(5);
    expect(feedReducer(failed, { type: 'start', request: 'load-more', requestId: 3 })).toMatchObject({ status: 'loading', request: 'load-more' });
  });

  it('keeps the posts when a refresh fails, and replaces them when it succeeds', () => {
    const failed = run(
      [
        { type: 'start', request: 'refresh', requestId: 2 },
        { type: 'failed', requestId: 2, error: { kind: 'network' } },
      ],
      homeLoaded(),
    );
    expect(failed).toMatchObject({ status: 'error', error: { kind: 'network' } });
    expect(failed.items).toHaveLength(5);
    const refreshed = run(
      [
        { type: 'start', request: 'refresh', requestId: 3 },
        { type: 'page', requestId: 3, page: { items: [post(11), post(10)], nextCursor: null, seenPostId: pid(10) } },
      ],
      failed,
    );
    expect(ids(refreshed.items)).toEqual([11, 10]);
    expect(refreshed).toMatchObject({ status: 'done', seenPostId: pid(10) });
  });

  it('empties the feed when a refresh or next page finds it can no longer be read', () => {
    const forbidden: ApiError = { kind: 'http', status: 403, code: 'forbidden', title: null, detail: null, fieldErrors: [], retryAfterSeconds: null };
    const refreshed = run(
      [
        { type: 'start', request: 'refresh', requestId: 2 },
        { type: 'failed', requestId: 2, error: forbidden },
      ],
      groupLoaded(),
    );
    expect(refreshed).toMatchObject({ loaded: false, status: 'error', error: forbidden, pinned: [], items: [], pinnedSection: true });
    const paged = run(
      [
        { type: 'start', request: 'load-more', requestId: 2 },
        { type: 'failed', requestId: 2, error: { ...forbidden, status: 404, code: 'not_found' } },
      ],
      homeLoaded(),
    );
    expect(paged).toMatchObject({ loaded: false, status: 'error', items: [] });
  });

  it('keeps the posts when a 403 or 404 doesn’t come from Beacon (a proxy, firewall or maintenance page)', () => {
    for (const status of [403, 404]) {
      const failed = run(
        [
          { type: 'start', request: 'refresh', requestId: 2 },
          { type: 'failed', requestId: 2, error: { kind: 'http', status, code: null, title: null, detail: null, fieldErrors: [], retryAfterSeconds: null } },
        ],
        homeLoaded(),
      );
      expect(failed).toMatchObject({ loaded: true, status: 'error' });
      expect(failed.items).toHaveLength(5);
    }
  });

  it('shows pinned posts in their own section on group feeds only, never twice', () => {
    const state = run(
      [
        { type: 'start', request: 'initial', requestId: 1 },
        { type: 'page', requestId: 1, page: { pinned: [post(3, { pinned: true })], items: [post(9), post(3, { pinned: true })], nextCursor: null } },
      ],
      initialFeedState({ pinnedSection: true }),
    );
    expect(ids(state.pinned)).toEqual([3]);
    expect(ids(state.items)).toEqual([9]);
    const home = run([{ type: 'page', requestId: 0, page: { pinned: [post(3)], items: [post(9)], nextCursor: null } }]);
    expect(home.pinned).toEqual([]);
  });
});

describe('the "New since you last looked" divider', () => {
  it('goes above the first post at or below the marker', () => {
    expect(unreadDividerIndex([post(10), post(9), post(8), post(7), post(6)], pid(7))).toBe(3);
  });

  it('goes above the next older post when the seen post has been deleted', () => {
    expect(unreadDividerIndex([post(10), post(9), post(6)], pid(7))).toBe(2);
  });

  it('is left out without a marker, when nothing is new, or before a loaded page reaches the marker', () => {
    expect(unreadDividerIndex([post(10), post(9)], null)).toBeNull();
    expect(unreadDividerIndex([post(10), post(9)], pid(10))).toBeNull();
    expect(unreadDividerIndex([post(10), post(9)], pid(3))).toBeNull();
    expect(unreadDividerIndex([], pid(3))).toBeNull();
  });

  it('compares IDs regardless of letter case', () => {
    const upper = { id: 'ABCDEF00-0000-7000-8000-000000000002' };
    expect(unreadDividerIndex([upper, { id: 'abcdef00-0000-7000-8000-000000000001' }], 'abcdef00-0000-7000-8000-000000000001')).toBe(1);
  });

  it('stays put while later pages arrive with the marker the app has since moved', () => {
    const state = run(
      [
        { type: 'start', request: 'load-more', requestId: 2 },
        { type: 'page', requestId: 2, page: { items: [post(5)], nextCursor: null, seenPostId: pid(10) } },
      ],
      homeLoaded(),
    );
    expect(state.seenPostId).toBe(pid(7));
    expect(feedRows(state).map((row) => row.key)).toEqual([
      `post:${pid(10)}`,
      `post:${pid(9)}`,
      `post:${pid(8)}`,
      'divider:new',
      `post:${pid(7)}`,
      `post:${pid(6)}`,
      `post:${pid(5)}`,
    ]);
  });

  it('never goes right under the person’s own new post', () => {
    const posted = run([
      { type: 'start', request: 'initial', requestId: 1 },
      { type: 'page', requestId: 1, page: { items: [post(10), post(9)], nextCursor: null, seenPostId: pid(10) } },
      { type: 'post-created', post: post(12) },
    ]);
    expect(feedRows(posted).map((row) => row.key)).toEqual([`post:${pid(12)}`, `post:${pid(10)}`, `post:${pid(9)}`]);
  });

  it('still goes above the first seen post when others posted before the person did', () => {
    const posted = run([
      { type: 'start', request: 'initial', requestId: 1 },
      { type: 'page', requestId: 1, page: { items: [post(11), post(10), post(9)], nextCursor: null, seenPostId: pid(10) } },
      { type: 'post-created', post: post(12) },
    ]);
    expect(feedRows(posted).map((row) => row.key)).toEqual([`post:${pid(12)}`, `post:${pid(11)}`, 'divider:new', `post:${pid(10)}`, `post:${pid(9)}`]);
  });

  it('lists pinned posts before the others in group feeds', () => {
    const rows = feedRows(groupLoaded());
    expect(rows[0]).toMatchObject({ kind: 'post', section: 'pinned', key: `pinned:${pid(3)}` });
    expect(rows.slice(1).every((row) => row.kind === 'post' && row.section === 'latest')).toBe(true);
  });
});

describe('marking the feed seen', () => {
  it('sends the newest post shown when it is newer than the marker and than anything sent', () => {
    expect(seenMarkerToSend(pid(10), null, pid(7))).toBe(pid(10));
    expect(seenMarkerToSend(pid(10), null, null)).toBe(pid(10));
  });

  it('sends nothing that would not move the marker forward', () => {
    expect(seenMarkerToSend(pid(10), pid(10), pid(7))).toBeNull();
    expect(seenMarkerToSend(pid(9), pid(10), null)).toBeNull();
    expect(seenMarkerToSend(pid(7), null, pid(7))).toBeNull();
    expect(seenMarkerToSend(null, null, null)).toBeNull();
  });
});

describe('the newest post the server has listed', () => {
  it('comes from first pages and "New posts", never from the person’s own new posts', () => {
    const posted = run([{ type: 'post-created', post: post(12) }], homeLoaded());
    expect(posted.newestFetchedId).toBe(pid(10));
    const shown = run(
      [
        { type: 'checked', page: { items: [post(12), post(11), post(10)], nextCursor: 'c2' } },
        { type: 'show-pending', requestId: 9 },
      ],
      posted,
    );
    expect(shown.newestFetchedId).toBe(pid(12));
  });

  it('moves up to the person’s own post once a check finds nothing missing above it', () => {
    const state = run(
      [
        { type: 'post-created', post: post(12) },
        { type: 'checked', page: { items: [post(12), post(10), post(9), post(8), post(7)], nextCursor: 'c2' } },
      ],
      homeLoaded(),
    );
    expect(state.newestFetchedId).toBe(pid(12));
  });

  it('moves to the next older post when it is deleted', () => {
    const state = run([{ type: 'post-created', post: post(12) }, { type: 'post-removed', postId: pid(10) }], homeLoaded());
    expect(state.newestFetchedId).toBe(pid(9));
  });
});

describe('background checks', () => {
  it('holds newer posts behind "New posts" instead of moving the feed', () => {
    const fresh = { items: [post(12), post(11), post(10)], nextCursor: 'n2', seenPostId: pid(10) };
    const checked = feedReducer(homeLoaded(), { type: 'checked', page: fresh });
    expect(ids(checked.items)).toEqual([10, 9, 8, 7, 6]);
    expect(checked.pending).toBe(fresh);

    const shown = feedReducer(checked, { type: 'show-pending', requestId: 2 });
    expect(ids(shown.items)).toEqual([12, 11, 10]);
    expect(shown).toMatchObject({ pending: null, nextCursor: 'n2', seenPostId: pid(10) });
    expect(unreadDividerIndex(shown.items, shown.seenPostId)).toBe(2);
  });

  it('takes edits to posts on screen without moving anything', () => {
    const edited = post(9, { body: 'Edited', editedAt: '2026-12-31T10:00:00Z' });
    const checked = feedReducer(homeLoaded(), { type: 'checked', page: { items: [post(10), edited, post(8)], nextCursor: 'x' } });
    expect(ids(checked.items)).toEqual([10, 9, 8, 7, 6]);
    expect(checked.items[1]).toBe(edited);
    expect(checked.pending).toBeNull();
  });

  it('leaves pin changes in group feeds for the next refresh, because they move posts', () => {
    // 8 was pinned elsewhere: it stays where it is for now. 3 is in neither list, so it has gone.
    const checked = feedReducer(groupLoaded(), {
      type: 'checked',
      page: { pinned: [post(8, { pinned: true })], items: [post(9, { body: 'Edited' }), post(7)], nextCursor: 'x' },
    });
    expect(ids(checked.pinned)).toEqual([]);
    expect(ids(checked.items)).toEqual([9, 8, 7, 6, 5]);
    expect(checked.items[0]!.body).toBe('Edited');
    expect(checked.items[1]!.pinned).toBe(false);
  });

  it('shows posts straight away when the feed was empty', () => {
    const empty = run([{ type: 'page', requestId: 0, page: { items: [], nextCursor: null, seenPostId: null } }]);
    const checked = feedReducer(empty, { type: 'checked', page: { items: [post(1)], nextCursor: null, seenPostId: null } });
    expect(ids(checked.items)).toEqual([1]);
    expect(checked.pending).toBeNull();
  });

  it('is ignored until a first page has loaded', () => {
    const loading = initialFeedState();
    expect(feedReducer(loading, { type: 'checked', page: { items: [post(1)], nextCursor: null } })).toBe(loading);
  });

  it('recognises posts missing from the range on screen', () => {
    expect(isNewer(pid(2), pid(1))).toBe(true);
    expect(hasUnseenPosts([post(5)], [post(6), post(5)])).toBe(true);
    expect(hasUnseenPosts([post(5)], [post(5)])).toBe(false);
    expect(hasUnseenPosts([post(5)], [])).toBe(false);
    expect(hasUnseenPosts([], [post(1)])).toBe(true);
  });

  it('finds posts written just before the person’s own post that was put at the top', () => {
    const own = feedReducer(homeLoaded(), { type: 'post-created', post: post(12) });
    const checked = feedReducer(own, { type: 'checked', page: { items: [post(12), post(11), post(10), post(9)], nextCursor: 'n2', seenPostId: pid(10) } });
    expect(checked.pending).not.toBeNull();
  });

  it('ignores a next page still loading when "New posts" replaces the list', () => {
    const checked = run(
      [
        { type: 'checked', page: { items: [post(12), post(11), post(10)], nextCursor: 'n2', seenPostId: pid(10) } },
        { type: 'start', request: 'load-more', requestId: 2 },
        { type: 'show-pending', requestId: 3 },
        { type: 'page', requestId: 2, page: { items: [post(5), post(4)], nextCursor: 'c3' } },
      ],
      homeLoaded(),
    );
    expect(ids(checked.items)).toEqual([12, 11, 10]);
    expect(checked).toMatchObject({ nextCursor: 'n2', status: 'done' });
    expect(canLoadMore(checked)).toBe(true);
  });

  it('drops posts held behind "New posts" when the person changes a post, so nothing stale comes back', () => {
    const fresh = { items: [post(12), post(11), post(10)], nextCursor: 'n2' };
    for (const action of [
      { type: 'post-removed', postId: pid(11) },
      { type: 'post-updated', post: post(10, { body: 'Edited' }) },
      { type: 'post-created', post: post(13) },
    ] as const) {
      const state = run([{ type: 'checked', page: fresh }, action], homeLoaded());
      expect(state.pending).toBeNull();
    }
  });

  it('keeps the same list when nothing changed', () => {
    const list = [post(2), post(1)];
    expect(refreshInPlace(list, [post(3)])).toBe(list);
  });
});

describe('newPostsNotice', () => {
  const waiting = (items: Post[], nextCursor: string | null = 'c2') => feedReducer(homeLoaded(), { type: 'checked', page: { items, nextCursor } });

  it('says how many posts are waiting, and tells screen readers where the button is', () => {
    expect(newPostsNotice(waiting([post(11), post(10), post(9)]))).toEqual({
      count: 1,
      label: '1 new post',
      announcement: '1 new post is available. The button at the top of the feed shows it.',
      hint: 'Shows it at the top of the feed',
    });
    expect(newPostsNotice(waiting([post(13), post(12), post(11), post(10)]))).toMatchObject({
      count: 3,
      label: '3 new posts',
      announcement: '3 new posts are available. The button at the top of the feed shows them.',
      hint: 'Shows them at the top of the feed',
    });
  });

  it('says "20+" when a whole page of new posts came with more beyond', () => {
    const page = Array.from({ length: 20 }, (_, index) => post(40 - index));
    expect(newPostsNotice(waiting(page))).toMatchObject({ count: 20, label: '20+ new posts', announcement: '20 or more new posts are available. The button at the top of the feed shows them.' });
    // The whole feed, with nothing beyond: exactly that many.
    expect(newPostsNotice(waiting(page, null))?.label).toBe('20 new posts');
  });

  it('is there only while posts are waiting', () => {
    expect(newPostsNotice(homeLoaded())).toBeNull();
  });
});

describe('pendingCount', () => {
  it('counts the posts "New posts" would add, not the ones already listed', () => {
    const checked = feedReducer(homeLoaded(), { type: 'checked', page: { items: [post(12), post(11), post(10), post(9)], nextCursor: 'c2' } });
    expect(pendingCount(checked)).toBe(2);
    expect(pendingCount(homeLoaded())).toBe(0);
  });
});

describe('posts a check no longer finds', () => {
  it('leave the feed when they fall within the range the page covers', () => {
    const checked = feedReducer(homeLoaded(), { type: 'checked', page: { items: [post(10), post(8), post(7)], nextCursor: 'c2' } });
    expect(ids(checked.items)).toEqual([10, 8, 7, 6]);
  });

  it('leave the feed below the page as well when the page is the whole feed', () => {
    const checked = feedReducer(homeLoaded(), { type: 'checked', page: { items: [post(10), post(8)], nextCursor: null } });
    expect(ids(checked.items)).toEqual([10, 8]);
  });

  it('leave the feed while newer posts wait behind "New posts"', () => {
    const checked = feedReducer(homeLoaded(), { type: 'checked', page: { items: [post(11), post(10), post(8), post(7)], nextCursor: 'c2' } });
    expect(ids(checked.items)).toEqual([10, 8, 7, 6]);
    expect(checked.pending).not.toBeNull();
  });

  it('stay when they are the person’s own posts since the server last listed the feed', () => {
    const posted = feedReducer(homeLoaded(), { type: 'post-created', post: post(12) });
    const checked = feedReducer(posted, { type: 'checked', page: { items: [post(10), post(9), post(8)], nextCursor: 'c2' } });
    expect(ids(checked.items)).toEqual([12, 10, 9, 8, 7, 6]);
  });

  it('leave the pinned section when deleted; a post unpinned elsewhere waits for a refresh', () => {
    const deleted = feedReducer(groupLoaded(), {
      type: 'checked',
      page: { pinned: [], items: [post(9), post(8), post(7), post(6), post(5), post(4)], nextCursor: null },
    });
    expect(ids(deleted.pinned)).toEqual([]);
    expect(ids(deleted.items)).toEqual([9, 8, 7, 6, 5]);
    const unpinned = feedReducer(groupLoaded(), {
      type: 'checked',
      page: { pinned: [], items: [post(9), post(8), post(7), post(6), post(5), post(3)], nextCursor: null },
    });
    expect(ids(unpinned.pinned)).toEqual([3]);
  });

  it('leave the pinned section when deleted, even when older than a first page with more to come', () => {
    // The first page lists every pinned post, so one missing from it has gone, whatever its date.
    const checked = feedReducer(groupLoaded(), {
      type: 'checked',
      page: { pinned: [], items: [post(9), post(8), post(7), post(6), post(5)], nextCursor: 'c2' },
    });
    expect(ids(checked.pinned)).toEqual([]);
    expect(ids(checked.items)).toEqual([9, 8, 7, 6, 5]);
  });

  it('leave the pinned section even when newer than every other post', () => {
    const loaded = run(
      [
        { type: 'start', request: 'initial', requestId: 1 },
        { type: 'page', requestId: 1, page: { pinned: [post(20, { pinned: true })], items: [post(9), post(8)], nextCursor: 'c2' } },
      ],
      initialFeedState({ pinnedSection: true }),
    );
    const checked = feedReducer(loaded, { type: 'checked', page: { pinned: [], items: [post(9), post(8)], nextCursor: 'c2' } });
    expect(ids(checked.pinned)).toEqual([]);
  });

  it('hand the seen marker over to the next older post', () => {
    const checked = feedReducer(homeLoaded(), { type: 'checked', page: { items: [post(9), post(8), post(7)], nextCursor: 'c2' } });
    expect(ids(checked.items)).toEqual([9, 8, 7, 6]);
    expect(checked.newestFetchedId).toBe(pid(9));
  });
});

describe("the person's own changes", () => {
  it('puts a new post at the top, once', () => {
    const created = feedReducer(homeLoaded(), { type: 'post-created', post: post(11) });
    expect(ids(created.items)).toEqual([11, 10, 9, 8, 7, 6]);
    expect(feedReducer(created, { type: 'post-created', post: post(11) })).toBe(created);
  });

  it('replaces an edited post where it is', () => {
    const updated = feedReducer(homeLoaded(), { type: 'post-updated', post: post(8, { body: 'Edited' }) });
    expect(updated.items[2]!.body).toBe('Edited');
  });

  it('moves a pinned post into the pinned section, most recently pinned first', () => {
    const pinned = feedReducer(groupLoaded(), { type: 'post-updated', post: post(7, { pinned: true }) });
    expect(ids(pinned.pinned)).toEqual([7, 3]);
    expect(ids(pinned.items)).toEqual([9, 8, 6, 5]);
  });

  it('puts an unpinned post back in date order when it falls within the loaded pages', () => {
    const state = run(
      [
        { type: 'post-updated', post: post(7, { pinned: true }) },
        { type: 'post-updated', post: post(7, { pinned: false }) },
      ],
      groupLoaded(),
    );
    expect(ids(state.pinned)).toEqual([3]);
    expect(ids(state.items)).toEqual([9, 8, 7, 6, 5]);
  });

  it('leaves an unpinned older post to come back with its own page', () => {
    const unpinned = feedReducer(groupLoaded(), { type: 'post-updated', post: post(3, { pinned: false }) });
    expect(unpinned.pinned).toEqual([]);
    expect(ids(unpinned.items)).toEqual([9, 8, 7, 6, 5]);
    const atTheEnd = feedReducer({ ...groupLoaded(), nextCursor: null }, { type: 'post-updated', post: post(3, { pinned: false }) });
    expect(ids(atTheEnd.items)).toEqual([9, 8, 7, 6, 5, 3]);
  });

  it('shows pin changes as labels in feeds without a pinned section', () => {
    const updated = feedReducer(homeLoaded(), { type: 'post-updated', post: post(9, { pinned: true }) });
    expect(ids(updated.items)).toEqual([10, 9, 8, 7, 6]);
    expect(updated.items[1]!.pinned).toBe(true);
  });

  it('changes only the part of a post an engagement change names, wherever the feed lists it', () => {
    const liked = { ...noReactionsFixture(), counts: { ...noReactionsFixture().counts, like: 1 }, total: 1, viewerReaction: 'like' as const, recent: [] };
    const edited = feedReducer(homeLoaded(), { type: 'post-updated', post: post(8, { body: 'Edited', commentCount: 4 }) });
    const patched = feedReducer(edited, { type: 'post-patched', postId: pid(8), patch: { reactions: liked } });
    expect(patched.items[2]).toEqual({ ...edited.items[2], reactions: liked });

    const pinned = feedReducer(groupLoaded(), { type: 'post-patched', postId: pid(3), patch: { commentCount: 7 } });
    expect(pinned.pinned[0]!.commentCount).toBe(7);
  });

  it('leaves a feed that doesn’t list the post as it was', () => {
    const state = homeLoaded();
    expect(feedReducer(state, { type: 'post-patched', postId: pid(99), patch: { commentCount: 7 } })).toBe(state);
  });

  it('removes deleted posts, and the posts of a group the person left', () => {
    const removed = feedReducer(groupLoaded(), { type: 'post-removed', postId: pid(3) });
    expect(removed.pinned).toEqual([]);
    const other = post(4, { group: { id: 'g-2', name: 'Ops', privacy: 'open' } });
    const left = run(
      [
        { type: 'post-created', post: other },
        { type: 'group-left', groupId: 'g-1' },
      ],
      homeLoaded(),
    );
    expect(ids(left.items)).toEqual([4]);
  });
});

describe('live updates', () => {
  it('sets an event’s counts wherever the feed lists the post, the posts waiting included', () => {
    const waiting = feedReducer(homeLoaded(), { type: 'checked', page: { items: [post(11), post(10), post(9)], nextCursor: 'c2' } });
    const counted = feedReducer(waiting, { type: 'post-live', postId: pid(10), counts: { commentCount: 4, seenCount: 2 } });
    expect(counted.items.find((p) => p.id === pid(10))).toMatchObject({ commentCount: 4, seenCount: 2 });
    expect(counted.pending?.items.find((p) => p.id === pid(10))).toMatchObject({ commentCount: 4 });
    // A feed without the post, or counts it has already, stay as they were.
    expect(feedReducer(counted, { type: 'post-live', postId: pid(99), counts: { commentCount: 1 } })).toBe(counted);
    expect(feedReducer(counted, { type: 'post-live', postId: pid(10), counts: { commentCount: 4 } })).toBe(counted);
  });

  it('puts an edited post back where it is, pinned or not, without dropping the posts waiting', () => {
    const waiting = feedReducer(groupLoaded(), { type: 'checked', page: { pinned: [post(3, { pinned: true })], items: [post(10), post(9)], nextCursor: 'c2' } });
    const edited = feedReducer(waiting, { type: 'post-refreshed', post: post(8, { body: 'Edited', pinned: true }) });
    // Pinned elsewhere: its label changes, not its place, until the feed is next refreshed.
    expect(ids(edited.items)).toEqual([9, 8, 7, 6, 5]);
    expect(edited.items[1]).toMatchObject({ body: 'Edited', pinned: true });
    expect(edited.pending).not.toBeNull();
    const unpinned = feedReducer(edited, { type: 'post-refreshed', post: post(3, { pinned: false }) });
    expect(unpinned.pinned.map((p) => p.pinned)).toEqual([false]);
    expect(feedReducer(unpinned, { type: 'post-refreshed', post: post(99) })).toBe(unpinned);
  });

  it('takes a post someone deleted away, from the posts waiting too', () => {
    const waiting = feedReducer(homeLoaded(), { type: 'checked', page: { items: [post(12), post(11), post(10)], nextCursor: 'c2' } });
    const gone = feedReducer(waiting, { type: 'post-deleted', postId: pid(12) });
    expect(ids(gone.pending?.items ?? [])).toEqual([11, 10]);
    expect(pendingCount(gone)).toBe(1);
    const listedGone = feedReducer(gone, { type: 'post-deleted', postId: pid(9) });
    expect(ids(listedGone.items)).toEqual([10, 8, 7, 6]);
    // Nothing new left waiting: no notice.
    expect(feedReducer(listedGone, { type: 'post-deleted', postId: pid(11) }).pending).toBeNull();
  });
});

describe('firstNewPostId', () => {
  it('is the first post, past any pinned ones, that wasn’t shown before', () => {
    const before = groupLoaded();
    const shown = new Set([...before.pinned, ...before.items].map((p) => p.id));
    const after = run(
      [
        { type: 'checked', page: { pinned: [post(3, { pinned: true })], items: [post(11), post(10), post(9)], nextCursor: 'c2' } },
        { type: 'show-pending', requestId: 2 },
      ],
      before,
    );
    expect(firstNewPostId(shown, after)).toBe(pid(11));
    expect(firstNewPostId(new Set(after.items.map((p) => p.id)), after)).toBeNull();
  });
});

describe('pullToRefresh', () => {
  it('refreshes a loaded feed, tries a failed first load again, and waits while the first page loads', () => {
    const loading = feedReducer(initialFeedState(), { type: 'start', request: 'initial', requestId: 1 });
    expect(pullToRefresh(loading)).toBeNull();
    const failed = feedReducer(loading, { type: 'failed', requestId: 1, error: { kind: 'network' } });
    // Home's pinned announcements sit above the error, and pulling checks them too.
    expect(pullToRefresh(failed)).toBe('retry');
    const loaded = feedReducer(loading, { type: 'page', requestId: 1, page: { items: [], nextCursor: null } });
    expect(pullToRefresh(loaded)).toBe('refresh');
  });
});
