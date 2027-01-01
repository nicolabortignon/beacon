import {CLIENT_HEADER, IDEMPOTENCY_KEY_HEADER, type Post} from '@beacon/core';
import {QueryObserver} from '@tanstack/react-query';
import {describe, expect, it, vi} from 'vitest';
import {design, everyone, groupRefOf, postFixture, postsFixture} from '../test/fixtures';
import {json, noContent} from '../test/mockApi';
import {
  type FeedData,
  type FeedPageData,
  feedKey,
  forgetGroupPosts,
  forgetPost,
  hasUnseenPosts,
  newIdempotencyKey,
  postKeys,
  postsApi,
  refreshShownPosts,
  showNewPost,
  storePost,
  unseenPosts,
  wasAddedHere
} from './posts';
import {createQueryClient} from './queryClient';

/** Answers every request with `response`, and keeps the requests. */
function answerWith(response: () => Response) {
  const requests: Request[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(input instanceof Request ? input : new Request(input, init));
      return response();
    })
  );
  return requests;
}

describe('postsApi', () => {
  it('posts with the Idempotency-Key and the client header, to the group in the path', async () => {
    const key = 'a'.repeat(32);
    const requests = answerWith(() => json(postFixture(1), {status: 201}));

    await postsApi.create('g/1', {body: 'Hi #team'}, key);

    const [request] = requests;
    expect(request?.method).toBe('POST');
    expect(new URL(request?.url ?? '').pathname).toBe('/api/v1/groups/g%2F1/posts');
    expect(request?.headers.get(IDEMPOTENCY_KEY_HEADER)).toBe(key);
    expect(request?.headers.get(CLIENT_HEADER)).toBe('web');
    expect(await request?.json()).toEqual({body: 'Hi #team'});
  });

  it('encodes a hashtag in the path, and leaves empty query values out', async () => {
    const requests = answerWith(() => json({tag: 'café', items: [], nextCursor: null}));

    await postsApi.hashtagPosts('café', {cursor: null});
    await postsApi.feed({cursor: 'next'});
    await postsApi.hashtags({q: ''});

    const [tagged, feed, hashtags] = requests.map(request => new URL(request.url));
    expect(tagged?.pathname).toBe('/api/v1/hashtags/caf%C3%A9/posts');
    expect([...(tagged?.searchParams ?? [])]).toEqual([['limit', '20']]);
    expect([...(feed?.searchParams ?? [])]).toEqual([
      ['cursor', 'next'],
      ['limit', '20']
    ]);
    expect(hashtags?.pathname).toBe('/api/v1/hashtags');
    expect([...(hashtags?.searchParams ?? [])]).toEqual([]);
  });

  it('resolves with nothing for 204 No Content', async () => {
    answerWith(() => noContent());

    await expect(postsApi.remove('p1')).resolves.toBeUndefined();
    await expect(postsApi.markSeen('p1')).resolves.toBeUndefined();
  });
});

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

describe('unseenPosts', () => {
  const shown = postsFixture(3, 10); // 10, 9, 8
  const page = (items: Post[]) => ({items});

  it('lists the posts the feed doesn’t show yet, newest first', () => {
    expect(ids(unseenPosts(page(shown), postsFixture(5, 12)))).toEqual(ids(postsFixture(2, 12)));
  });

  it('leaves out the reader’s own', () => {
    const mine = postFixture(12, {author: {...postFixture(12).author, id: 'reader'}});
    expect(ids(unseenPosts(page(shown), [mine, postFixture(11), ...shown], 'reader'))).toEqual([
      postFixture(11).id
    ]);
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

  it('asks again for a deleted post on screen, for its page to say it’s gone', async () => {
    const queryClient = createQueryClient({maxRetries: 0});
    const post = postFixture(5);
    const requests = answerWith(() => json({code: 'not_found'}, {status: 404}));
    queryClient.setQueryData(postKeys.detail(post.id), post);
    const observer = new QueryObserver(queryClient, {
      queryKey: postKeys.detail(post.id),
      queryFn: () => postsApi.get(post.id),
      staleTime: Infinity
    });
    const stop = observer.subscribe(() => {});

    forgetPost(queryClient, post.id, {refetchShown: true});

    await vi.waitFor(() => expect(observer.getCurrentResult().isError).toBe(true));
    expect(requests.map(request => new URL(request.url).pathname)).toEqual([
      `/api/v1/posts/${post.id}`
    ]);
    stop();
  });
});

describe('refreshShownPosts', () => {
  it('brings the posts a feed shows up to date, without adding or moving any', async () => {
    const queryClient = createQueryClient();
    const key = feedKey({kind: 'group', groupId: design.id});
    queryClient.setQueryData(
      key,
      feed(
        {pinned: [postFixture(1)], items: postsFixture(2, 10), nextCursor: 'cursor-1'},
        {items: postsFixture(2, 8), nextCursor: null}
      )
    );
    const answers: Record<string, unknown> = {
      '': {
        pinned: [postFixture(1, {commentCount: 4})],
        items: [postFixture(11), postFixture(10, {seenCount: 7}), postFixture(9)],
        nextCursor: 'cursor-1'
      },
      'cursor-1': {items: [postFixture(8, {commentCount: 2})], nextCursor: null}
    };
    const requests = answerWith(() => {
      const cursor = new URL(requests.at(-1)!.url).searchParams.get('cursor');
      return json(answers[cursor ?? '']);
    });

    await refreshShownPosts(queryClient, key);

    const data = queryClient.getQueryData<FeedData>(key)!;
    expect(data.pages.map(page => ids(page.items))).toEqual([
      ids(postsFixture(2, 10)),
      ids(postsFixture(2, 8))
    ]);
    expect(data.pages[0]?.pinned?.[0]?.commentCount).toBe(4);
    expect(data.pages[0]?.items[0]?.seenCount).toBe(7);
    expect(data.pages[1]?.items[0]?.commentCount).toBe(2);
    // The post that wasn't on the fresh page stays as it was.
    expect(data.pages[1]?.items[1]).toEqual(postFixture(7));
  });
});

describe('showNewPost', () => {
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
    return queryClient;
  }
  const firstItems = (
    queryClient: ReturnType<typeof createQueryClient>,
    key: readonly unknown[]
  ) => ids(queryClient.getQueryData<FeedData>(key)?.pages[0]?.items);

  it('puts the reader’s new post at the top of the home feed and its group’s feed', () => {
    const queryClient = setUp();
    const post = postFixture(2, {group: groupRefOf(design), body: 'Hello'});

    showNewPost(queryClient, post);

    for (const key of [feedKey({kind: 'home'}), feedKey({kind: 'group', groupId: design.id})]) {
      expect(firstItems(queryClient, key)).toEqual([post.id, postFixture(1).id]);
    }
    expect(firstItems(queryClient, feedKey({kind: 'group', groupId: everyone.id}))).toEqual([]);
    expect(queryClient.getQueryData(postKeys.detail(post.id))).toEqual(post);
    expect(wasAddedHere(post)).toBe(true);
    expect(wasAddedHere(postFixture(1))).toBe(false);
  });

  it('puts it in its place by ID when answers arrive out of order', () => {
    const queryClient = setUp();
    const earlier = postFixture(2, {group: groupRefOf(design)});
    const later = postFixture(3, {group: groupRefOf(design)});

    showNewPost(queryClient, later);
    showNewPost(queryClient, earlier);

    for (const key of [feedKey({kind: 'home'}), feedKey({kind: 'group', groupId: design.id})]) {
      expect(firstItems(queryClient, key)).toEqual([later.id, earlier.id, postFixture(1).id]);
    }
  });

  it('never lists it twice when a refetch already brought it in', () => {
    const queryClient = setUp();
    const post = postFixture(1);

    showNewPost(queryClient, post);

    expect(firstItems(queryClient, feedKey({kind: 'home'}))).toEqual([post.id]);
  });
});

describe('newIdempotencyKey', () => {
  it('makes 32 hex digits (the header allows 1–64 visible ASCII), new each time', () => {
    const key = newIdempotencyKey();
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(newIdempotencyKey()).not.toBe(key);
  });
});
