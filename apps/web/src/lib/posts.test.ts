import type {Post} from '@beacon/core';
import {describe, expect, it} from 'vitest';
import {design, everyone, groupRefOf, postFixture, postsFixture} from '../test/fixtures';
import {
  type FeedData,
  type FeedPageData,
  feedKey,
  forgetGroupPosts,
  forgetPost,
  hasUnseenPosts,
  insertOptimistically,
  isPendingPost,
  newIdempotencyKey,
  postKeys,
  storePost,
  wasAddedHere
} from './posts';
import {createQueryClient} from './queryClient';

function feed(...pages: FeedPageData[]): FeedData {
  return {pages, pageParams: pages.map((_, index) => (index === 0 ? null : `cursor-${index}`))};
}

const ids = (posts: readonly Post[] | undefined) => (posts ?? []).map(post => post.id);

describe('hasUnseenPosts', () => {
  const shown = postsFixture(3, 10); // 10, 9, 8
  const page = (items: Post[], pinned?: Post[]) => ({items, pinned});

  it('is false when the newest page matches what the feed shows', () => {
    expect(hasUnseenPosts(page(shown), postsFixture(3, 10))).toBe(false);
  });

  it('is true for a post newer than the feed shows', () => {
    expect(hasUnseenPosts(page(shown), postsFixture(3, 11))).toBe(true);
  });

  it('notices posts that arrived below one the reader just wrote', () => {
    const mine = postFixture(12);
    expect(hasUnseenPosts(page([mine, ...shown]), [mine, postFixture(11), ...shown])).toBe(true);
  });

  it('ignores older posts that move up because newer ones were deleted', () => {
    expect(
      hasUnseenPosts(page(shown), [postFixture(10), postFixture(8), postFixture(7)])
    ).toBe(false);
  });

  it('counts pinned posts as shown', () => {
    const [ten, nine, eight] = shown;
    expect(hasUnseenPosts(page([ten!, eight!], [nine!]), shown)).toBe(false);
  });
});

describe('forgetGroupPosts', () => {
  it('only takes an open group’s posts out of the home feed, as they stay readable', () => {
    const queryClient = createQueryClient();
    const open = postFixture(5, {group: groupRefOf(design)});
    const other = postFixture(4, {group: groupRefOf(everyone)});
    const page = {items: [open, other], nextCursor: null};
    queryClient.setQueryData(feedKey({kind: 'home'}), feed(page));
    queryClient.setQueryData(feedKey({kind: 'hashtag', tag: 'launch'}), feed(page));
    queryClient.setQueryData(feedKey({kind: 'group', groupId: design.id}), feed(page));
    queryClient.setQueryData(postKeys.detail(open.id), open);

    forgetGroupPosts(queryClient, design.id, {stillReadable: true});

    const itemsOf = (source: Parameters<typeof feedKey>[0]) =>
      ids(queryClient.getQueryData<FeedData>(feedKey(source))?.pages[0]?.items);
    expect(itemsOf({kind: 'home'})).toEqual([other.id]);
    expect(itemsOf({kind: 'hashtag', tag: 'launch'})).toEqual([open.id, other.id]);
    expect(itemsOf({kind: 'group', groupId: design.id})).toEqual([open.id, other.id]);
    expect(queryClient.getQueryData(postKeys.detail(open.id))).toEqual(open);
  });
});

describe('cached feeds', () => {
  it('replaces an edited post wherever it appears', () => {
    const queryClient = createQueryClient();
    const post = postFixture(5);
    queryClient.setQueryData(feedKey({kind: 'home'}), feed({items: [post], nextCursor: null}));
    queryClient.setQueryData(
      feedKey({kind: 'hashtag', tag: 'launch'}),
      feed({items: [post], nextCursor: null})
    );

    const edited = {...post, body: 'Edited', editedAt: '2026-12-31T10:00:00Z'};
    storePost(queryClient, edited);

    for (const source of [{kind: 'home'}, {kind: 'hashtag', tag: 'launch'}] as const) {
      const cached = queryClient.getQueryData<FeedData>(feedKey(source));
      expect(cached?.pages[0]?.items[0]).toEqual(edited);
    }
    expect(queryClient.getQueryData(postKeys.detail(post.id))).toEqual(edited);
  });

  it('moves a newly pinned post to the top of its group’s pinned posts', () => {
    const queryClient = createQueryClient();
    const key = feedKey({kind: 'group', groupId: design.id});
    const pinned = postFixture(1, {pinned: true});
    queryClient.setQueryData(
      key,
      feed({pinned: [pinned], items: postsFixture(3, 10), nextCursor: 'more'})
    );

    storePost(queryClient, postFixture(9, {pinned: true}));

    const [page] = queryClient.getQueryData<FeedData>(key)!.pages;
    expect(ids(page?.pinned)).toEqual([postFixture(9).id, pinned.id]);
    expect(ids(page?.items)).toEqual([postFixture(10).id, postFixture(8).id]);
  });

  it('puts an unpinned post back in its place among the loaded posts', () => {
    const queryClient = createQueryClient();
    const key = feedKey({kind: 'group', groupId: design.id});
    queryClient.setQueryData(
      key,
      feed(
        {pinned: [postFixture(7, {pinned: true})], items: postsFixture(2, 10), nextCursor: 'p2'},
        {items: postsFixture(2, 6), nextCursor: null}
      )
    );

    storePost(queryClient, postFixture(7));

    const pages = queryClient.getQueryData<FeedData>(key)!.pages;
    expect(ids(pages[0]?.pinned)).toEqual([]);
    expect(ids(pages[1]?.items)).toEqual([postFixture(7).id, postFixture(6).id, postFixture(5).id]);
  });

  it('leaves an unpinned post for later when its place isn’t loaded yet', () => {
    const queryClient = createQueryClient();
    const key = feedKey({kind: 'group', groupId: design.id});
    queryClient.setQueryData(
      key,
      feed({pinned: [postFixture(2, {pinned: true})], items: postsFixture(2, 10), nextCursor: 'p2'})
    );

    storePost(queryClient, postFixture(2));

    const [page] = queryClient.getQueryData<FeedData>(key)!.pages;
    expect(ids(page?.pinned)).toEqual([]);
    expect(ids(page?.items)).toEqual(ids(postsFixture(2, 10)));
  });

  it('takes a deleted post out of every feed', () => {
    const queryClient = createQueryClient();
    const post = postFixture(5, {pinned: true});
    queryClient.setQueryData(
      feedKey({kind: 'group', groupId: design.id}),
      feed({pinned: [post], items: [postFixture(4)], nextCursor: null})
    );
    queryClient.setQueryData(feedKey({kind: 'home'}), feed({items: [post], nextCursor: null}));
    queryClient.setQueryData(postKeys.detail(post.id), post);

    forgetPost(queryClient, post.id);

    const group = queryClient.getQueryData<FeedData>(feedKey({kind: 'group', groupId: design.id}));
    expect(ids(group?.pages[0]?.pinned)).toEqual([]);
    expect(ids(group?.pages[0]?.items)).toEqual([postFixture(4).id]);
    expect(queryClient.getQueryData<FeedData>(feedKey({kind: 'home'}))?.pages[0]?.items).toEqual(
      []
    );
    expect(queryClient.getQueryData(postKeys.detail(post.id))).toBeUndefined();
  });
});

describe('insertOptimistically', () => {
  function setUp() {
    const queryClient = createQueryClient();
    queryClient.setQueryData(
      feedKey({kind: 'home'}),
      feed({items: [postFixture(1)], nextCursor: null})
    );
    queryClient.setQueryData(
      feedKey({kind: 'group', groupId: design.id}),
      feed({pinned: [], items: [postFixture(1)], nextCursor: null})
    );
    queryClient.setQueryData(
      feedKey({kind: 'group', groupId: everyone.id}),
      feed({pinned: [], items: [], nextCursor: null})
    );
    const {id: _id, ...draft} = postFixture(2, {group: groupRefOf(design), body: 'Hello'});
    return {queryClient, draft};
  }
  const firstItems = (
    queryClient: ReturnType<typeof createQueryClient>,
    key: readonly unknown[]
  ) => queryClient.getQueryData<FeedData>(key)?.pages[0]?.items ?? [];

  it('shows the post at once in the home and group feeds, then the server’s copy', async () => {
    const {queryClient, draft} = setUp();
    let resolve: (post: Post) => void = () => {};
    const sent = new Promise<Post>(done => (resolve = done));

    const result = insertOptimistically(queryClient, draft, sent);

    for (const key of [feedKey({kind: 'home'}), feedKey({kind: 'group', groupId: design.id})]) {
      const [first] = firstItems(queryClient, key);
      expect(first && isPendingPost(first)).toBe(true);
      expect(first?.body).toBe('Hello');
    }
    expect(firstItems(queryClient, feedKey({kind: 'group', groupId: everyone.id}))).toEqual([]);

    const saved = postFixture(2, {body: 'Hello'});
    resolve(saved);
    expect(await result).toEqual(saved);
    expect(ids(firstItems(queryClient, feedKey({kind: 'home'})))).toEqual([
      saved.id,
      postFixture(1).id
    ]);
    expect(wasAddedHere(saved)).toBe(true);
    expect(wasAddedHere(postFixture(1))).toBe(false);
  });

  it('takes the post out again when sending fails', async () => {
    const {queryClient, draft} = setUp();

    await expect(
      insertOptimistically(queryClient, draft, Promise.reject(new Error('offline')))
    ).rejects.toThrow('offline');

    expect(ids(firstItems(queryClient, feedKey({kind: 'home'})))).toEqual([postFixture(1).id]);
  });
});

describe('newIdempotencyKey', () => {
  it('makes 32 hex digits (the header allows 1–64 visible ASCII), new each time', () => {
    const key = newIdempotencyKey();
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(newIdempotencyKey()).not.toBe(key);
  });
});
