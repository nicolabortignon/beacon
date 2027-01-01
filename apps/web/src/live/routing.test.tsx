import type {Comment, Page, GroupSummary, Post} from '@beacon/core';
import {createRealtimeClient, type RealtimeClient} from '@beacon/realtime';
import {
  InfiniteQueryObserver,
  MutationObserver,
  type QueryClient,
  QueryClientProvider,
  type QueryKey,
  QueryObserver
} from '@tanstack/react-query';
import {act, renderHook} from '@testing-library/react';
import type {ReactNode} from 'react';
import {afterEach, describe, expect, it} from 'vitest';
import {groupKeys} from '../lib/groups';
import {notificationKeys} from '../lib/notifications';
import {
  type FeedData,
  type FeedPageData,
  feedKey,
  feedQuery,
  latestPostsQuery,
  postKeys
} from '../lib/posts';
import {createQueryClient} from '../lib/queryClient';
import {
  commentKeys,
  commentMutationKeys,
  type CommentsData,
  type RepliesData
} from '../posts/engagement/comments/commentsCache';
import {useReaction} from '../posts/engagement/useReaction';
import {
  commentFixture,
  commentsPageFixture,
  pollFixture,
  pollOptionsFixture,
  reactionsFixture
} from '../test/engagementFixtures';
import {latestSocket} from '../test/fakeWebSocket';
import {
  design,
  everyone,
  groupSummaryOf,
  member,
  owner,
  postFixture,
  postId,
  postsFixture
} from '../test/fixtures';
import {json, type MockApi, type MockRoutes, mockApi} from '../test/mockApi';
import {routeLiveEvents} from './routing';

const home = feedKey({kind: 'home'});
const designFeed = feedKey({kind: 'group', groupId: design.id});
const latestHome = latestPostsQuery({kind: 'home'}).queryKey;
const latestDesign = latestPostsQuery({kind: 'group', groupId: design.id}).queryKey;
const latestEveryone = latestPostsQuery({kind: 'group', groupId: everyone.id}).queryKey;
const latestTag = latestPostsQuery({kind: 'hashtag', tag: 'launch'}).queryKey;

function feed(...pages: FeedPageData[]): FeedData {
  return {pages, pageParams: pages.map((_, index) => (index === 0 ? null : `cursor-${index}`))};
}

let cleanUp: (() => void)[] = [];

afterEach(() => {
  for (const clean of cleanUp) clean();
  cleanUp = [];
});

interface SetUp {
  queryClient: QueryClient;
  client: RealtimeClient;
  api: MockApi;
  /** The server's side of the connection, live. */
  socket: ReturnType<typeof latestSocket>;
  stop: () => void;
}

/** A live connection whose events are routed into a fresh query client, as the owner. */
function setUp(routes: MockRoutes = {}): SetUp {
  const api = mockApi({routes});
  const queryClient = createQueryClient({maxRetries: 0});
  const client = createRealtimeClient({baseUrl: 'http://localhost:3000', auth: {kind: 'cookie'}});
  const stop = routeLiveEvents(client, queryClient, {readerId: owner.id, random: () => 0});
  client.start();
  const socket = latestSocket();
  socket.ready();
  cleanUp.push(() => {
    stop();
    client.stop();
    queryClient.clear();
  });
  return {queryClient, client, api, socket, stop};
}

/** Keeps a query on screen (observed), as a mounted component would: invalidating refetches it. */
function keepShown(observer: {subscribe: (listener: () => void) => () => void}) {
  cleanUp.push(observer.subscribe(() => {}));
}

const isInvalidated = (queryClient: QueryClient, key: QueryKey) =>
  queryClient.getQueryState(key)?.isInvalidated ?? false;

/** Lets the routing's (zero) waits and the fetches they start finish. */
const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 20)));

const posts = (queryClient: QueryClient, key: QueryKey): Post[] =>
  queryClient.getQueryData<FeedData>(key)?.pages.flatMap(page => page.items) ?? [];

describe('new posts', () => {
  function seedLatest(queryClient: QueryClient) {
    for (const key of [latestHome, latestDesign, latestEveryone, latestTag]) {
      queryClient.setQueryData<FeedPageData>(key, {items: [], nextCursor: null});
    }
  }

  it('has every feed that could show a new post check again', async () => {
    const {queryClient, socket} = setUp();
    seedLatest(queryClient);

    socket.send('post.created', {postId: postId(9), groupId: design.id, authorId: member.id});
    await settle();

    expect(isInvalidated(queryClient, latestHome)).toBe(true);
    expect(isInvalidated(queryClient, latestDesign)).toBe(true);
    expect(isInvalidated(queryClient, latestTag)).toBe(true);
    expect(isInvalidated(queryClient, latestEveryone)).toBe(false);
  });

  it('leaves the home feed alone for a group the reader isn’t in', async () => {
    const {queryClient, socket} = setUp();
    seedLatest(queryClient);
    queryClient.setQueryData<Page<GroupSummary>>(groupKeys.mine, {
      items: [groupSummaryOf(everyone)],
      nextCursor: null
    });

    socket.send('post.created', {postId: postId(9), groupId: design.id, authorId: member.id});
    await settle();

    expect(isInvalidated(queryClient, latestHome)).toBe(false);
    expect(isInvalidated(queryClient, latestDesign)).toBe(true);
  });

  it('ignores the reader’s own new posts, which this tab shows itself', async () => {
    const {queryClient, socket} = setUp();
    seedLatest(queryClient);

    socket.send('post.created', {postId: postId(9), groupId: design.id, authorId: owner.id});
    await settle();

    expect(isInvalidated(queryClient, latestHome)).toBe(false);
    expect(isInvalidated(queryClient, latestDesign)).toBe(false);
  });

  it('checks once for a burst of posts', async () => {
    const {queryClient, socket, api} = setUp({
      'GET /api/v1/feed': () => json({items: postsFixture(3, 12), nextCursor: null})
    });
    queryClient.setQueryData<FeedPageData>(latestHome, {items: [], nextCursor: null});
    keepShown(new QueryObserver(queryClient, latestPostsQuery({kind: 'home'})));

    for (const n of [10, 11, 12]) {
      socket.send('post.created', {postId: postId(n), groupId: design.id, authorId: member.id});
    }
    await settle();

    expect(api.calls('GET /api/v1/feed')).toHaveLength(1);
    expect(queryClient.getQueryData<FeedPageData>(latestHome)?.items).toHaveLength(3);
  });
});

describe('posts that change', () => {
  it('fetches an edited post and puts it in its place, even when it was pinned', async () => {
    const edited = postFixture(2, {body: 'Edited', pinned: true, editedAt: '2027-01-01T12:00:00Z'});
    const {queryClient, socket, api} = setUp({'GET /api/v1/posts/:id': () => json(edited)});
    queryClient.setQueryData(
      designFeed,
      feed({pinned: [], items: postsFixture(3, 3), nextCursor: null})
    );

    socket.send('post.updated', {postId: postId(2), groupId: design.id});
    await settle();

    expect(api.calls('GET /api/v1/posts/:id')).toHaveLength(1);
    const data = queryClient.getQueryData<FeedData>(designFeed)!;
    expect(data.pages[0]?.pinned).toEqual([]);
    expect(data.pages[0]?.items.map(post => post.body)).toEqual([
      'Post number 3',
      'Edited',
      'Post number 1'
    ]);
    expect(queryClient.getQueryData<Post>(postKeys.detail(postId(2)))?.body).toBe('Edited');
  });

  it('doesn’t ask about a post the tab hasn’t got', async () => {
    const {socket, api} = setUp({'GET /api/v1/posts/:id': () => json(postFixture(2))});

    socket.send('post.updated', {postId: postId(2), groupId: design.id});
    await settle();

    expect(api.calls('GET /api/v1/posts/:id')).toHaveLength(0);
  });

  it('takes a deleted post out of every feed', () => {
    const {queryClient, socket} = setUp();
    queryClient.setQueryData(home, feed({items: postsFixture(3, 3), nextCursor: null}));
    queryClient.setQueryData<FeedPageData>(latestHome, {
      items: postsFixture(3, 3),
      nextCursor: null
    });

    socket.send('post.deleted', {postId: postId(2), groupId: design.id});

    expect(posts(queryClient, home).map(post => post.id)).toEqual([postId(3), postId(1)]);
    expect(queryClient.getQueryData<FeedPageData>(latestHome)?.items).toHaveLength(2);
  });
});

describe('counts', () => {
  const post = postFixture(1, {
    commentCount: 2,
    seenCount: 1,
    reactions: reactionsFixture({like: 1}, 'like'),
    poll: pollFixture({
      options: pollOptionsFixture([1, 0]),
      voterCount: 1,
      viewerVotes: [pollOptionsFixture([1, 0])[0]!.id]
    })
  });

  function seeded(routes: MockRoutes = {}) {
    const setup = setUp(routes);
    setup.queryClient.setQueryData(home, feed({items: [post], nextCursor: null}));
    setup.queryClient.setQueryData(postKeys.detail(post.id), post);
    return setup;
  }

  const cached = (queryClient: QueryClient) => posts(queryClient, home)[0]!;

  it('keeps the seen-by count up to date', () => {
    const {queryClient, socket} = seeded();

    socket.send('seen.changed', {postId: post.id, groupId: design.id, seenCount: 5});

    expect(cached(queryClient).seenCount).toBe(5);
    expect(queryClient.getQueryData<Post>(postKeys.detail(post.id))?.seenCount).toBe(5);
  });

  it('keeps reactions up to date, with the reader’s own', () => {
    const {queryClient, socket} = seeded();

    socket.send('reactions.changed', {
      postId: post.id,
      commentId: null,
      groupId: design.id,
      counts: reactionsFixture({like: 2, love: 3}).counts,
      total: 5
    });

    expect(cached(queryClient).reactions).toEqual(reactionsFixture({like: 2, love: 3}, 'like'));
  });

  it('leaves a reaction the reader is changing to the answer they’re waiting for', async () => {
    const {queryClient, socket} = seeded({
      'PUT /api/v1/posts/:id/reaction': () => new Promise<Response>(() => {})
    });
    const {result} = renderHook(
      () =>
        useReaction({kind: 'post', id: post.id}, cached(queryClient).reactions, summary =>
          queryClient.setQueryData<FeedData>(
            home,
            feed({items: [{...post, reactions: summary}], nextCursor: null})
          )
        ),
      {
        wrapper: ({children}: {children: ReactNode}) => (
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        )
      }
    );
    act(() => result.current('love'));
    await settle();

    socket.send('reactions.changed', {
      postId: post.id,
      commentId: null,
      groupId: design.id,
      counts: reactionsFixture({like: 4}).counts,
      total: 4
    });

    expect(cached(queryClient).reactions).toEqual(reactionsFixture({love: 1}, 'love'));
  });

  it('keeps a poll’s votes up to date, with the reader’s own', () => {
    const {queryClient, socket} = seeded();
    const [first, second] = post.poll!.options;

    socket.send('poll.changed', {
      postId: post.id,
      groupId: design.id,
      options: [
        {id: first!.id, voteCount: 2},
        {id: second!.id, voteCount: 4}
      ],
      voterCount: 6,
      closedAt: '2027-01-01T12:00:00Z'
    });

    const poll = cached(queryClient).poll!;
    expect(poll.options.map(option => option.voteCount)).toEqual([2, 4]);
    expect(poll.voterCount).toBe(6);
    expect(poll.closedAt).toBe('2027-01-01T12:00:00Z');
    expect(poll.viewerVotes).toEqual([first!.id]);
  });

  describe('comments', () => {
    function withComments(items: Comment[], routes: MockRoutes = {}) {
      const setup = seeded(routes);
      setup.queryClient.setQueryData<CommentsData>(commentKeys.list(post.id), {
        pages: [commentsPageFixture(items)],
        pageParams: [null]
      });
      return setup;
    }

    it('counts a new comment and has the open thread load it', async () => {
      const {queryClient, socket} = withComments([commentFixture(1)]);

      socket.send('comment.created', {
        commentId: commentFixture(2).id,
        postId: post.id,
        groupId: design.id,
        parentId: null,
        authorId: member.id,
        commentCount: 3
      });
      await settle();

      expect(cached(queryClient).commentCount).toBe(3);
      expect(queryClient.getQueryData<Post>(postKeys.detail(post.id))?.commentCount).toBe(3);
      expect(isInvalidated(queryClient, commentKeys.list(post.id))).toBe(true);
    });

    it('doesn’t load a comment the reader just wrote here again', async () => {
      const mine = commentFixture(2, {author: {...commentFixture(2).author, id: owner.id}});
      const {queryClient, socket} = withComments([commentFixture(1), mine]);

      socket.send('comment.created', {
        commentId: mine.id,
        postId: post.id,
        groupId: design.id,
        parentId: null,
        authorId: owner.id,
        commentCount: 3
      });
      await settle();

      expect(cached(queryClient).commentCount).toBe(3);
      expect(isInvalidated(queryClient, commentKeys.list(post.id))).toBe(false);
    });

    it('has a thread load a new reply, and its comment’s reply count', async () => {
      const parent = commentFixture(1, {replyCount: 1});
      const {queryClient, socket} = withComments([parent]);
      queryClient.setQueryData<RepliesData>(commentKeys.replies(parent.id), {
        pages: [{items: [commentFixture(2, {parentId: parent.id})], nextCursor: null}],
        pageParams: [null]
      });

      socket.send('comment.created', {
        commentId: commentFixture(3).id,
        postId: post.id,
        groupId: design.id,
        parentId: parent.id,
        authorId: member.id,
        commentCount: 3
      });
      await settle();

      expect(isInvalidated(queryClient, commentKeys.replies(parent.id))).toBe(true);
      expect(isInvalidated(queryClient, commentKeys.list(post.id))).toBe(true);
    });

    it('has an edited comment loaded again', async () => {
      const {queryClient, socket} = withComments([commentFixture(1)]);

      socket.send('comment.updated', {
        commentId: commentFixture(1).id,
        postId: post.id,
        groupId: design.id
      });
      await settle();

      expect(isInvalidated(queryClient, commentKeys.list(post.id))).toBe(true);
    });

    it('takes a deleted comment away, and counts it', () => {
      const {queryClient, socket} = withComments([commentFixture(1), commentFixture(2)]);

      socket.send('comment.deleted', {
        commentId: commentFixture(1).id,
        postId: post.id,
        groupId: design.id,
        commentCount: 1
      });

      const data = queryClient.getQueryData<CommentsData>(commentKeys.list(post.id))!;
      expect(data.pages[0]?.items.map(comment => comment.id)).toEqual([commentFixture(2).id]);
      expect(data.pages[0]?.total).toBe(1);
      expect(cached(queryClient).commentCount).toBe(1);
    });

    it('takes a deleted reply away from its thread, and from its comment’s reply count', () => {
      const parent = commentFixture(1, {replyCount: 1});
      const reply = commentFixture(2, {parentId: parent.id});
      const {queryClient, socket} = withComments([parent]);
      queryClient.setQueryData<RepliesData>(commentKeys.replies(parent.id), {
        pages: [{items: [reply], nextCursor: null}],
        pageParams: [null]
      });

      socket.send('comment.deleted', {
        commentId: reply.id,
        postId: post.id,
        groupId: design.id,
        commentCount: 1
      });

      expect(
        queryClient.getQueryData<RepliesData>(commentKeys.replies(parent.id))?.pages[0]?.items
      ).toEqual([]);
      expect(
        queryClient.getQueryData<CommentsData>(commentKeys.list(post.id))?.pages[0]?.items[0]
          ?.replyCount
      ).toBe(0);
    });

    it('leaves a comment the reader is deleting here to the deletion', () => {
      const {queryClient, socket} = withComments([commentFixture(1), commentFixture(2)]);
      const deleting = new MutationObserver(queryClient, {
        mutationKey: commentMutationKeys.delete(commentFixture(1).id),
        mutationFn: () => new Promise(() => {})
      });
      void deleting.mutate();

      socket.send('comment.deleted', {
        commentId: commentFixture(1).id,
        postId: post.id,
        groupId: design.id,
        commentCount: 1
      });

      const data = queryClient.getQueryData<CommentsData>(commentKeys.list(post.id))!;
      expect(data.pages[0]?.items).toHaveLength(2);
      expect(cached(queryClient).commentCount).toBe(2);
    });

    it('updates a comment’s reactions, with the reader’s own', () => {
      const {queryClient, socket} = withComments([
        commentFixture(1, {reactions: reactionsFixture({funny: 1}, 'funny')})
      ]);

      socket.send('reactions.changed', {
        postId: post.id,
        commentId: commentFixture(1).id,
        groupId: design.id,
        counts: reactionsFixture({funny: 2}).counts,
        total: 2
      });

      expect(
        queryClient.getQueryData<CommentsData>(commentKeys.list(post.id))?.pages[0]?.items[0]
          ?.reactions
      ).toEqual(reactionsFixture({funny: 2}, 'funny'));
    });
  });
});

describe('the reader’s own events', () => {
  it('has notifications and their unread counts loaded again', async () => {
    const {queryClient, socket} = setUp();
    queryClient.setQueryData(notificationKeys.unreadCounts(), {notifications: 0, chat: 0});

    socket.send('notification.created', {notificationId: 'n1', kind: 'post_mention'});
    await settle();

    expect(isInvalidated(queryClient, notificationKeys.unreadCounts())).toBe(true);
  });

  it('has the reader’s groups and home feed checked again when memberships change', async () => {
    const {queryClient, socket} = setUp();
    queryClient.setQueryData(groupKeys.mine, {items: [], nextCursor: null});
    queryClient.setQueryData(groupKeys.detail(design.id), design);
    queryClient.setQueryData<FeedPageData>(latestHome, {items: [], nextCursor: null});

    socket.send('membership.changed', {groupId: design.id, role: 'member'});
    await settle();

    expect(isInvalidated(queryClient, groupKeys.mine)).toBe(true);
    expect(isInvalidated(queryClient, groupKeys.detail(design.id))).toBe(true);
    expect(isInvalidated(queryClient, latestHome)).toBe(true);
  });
});

describe('catching up after a resync', () => {
  it('refreshes what’s on screen without moving the feed, the rest when next shown', async () => {
    const fresh = [postFixture(4), postFixture(3, {commentCount: 9}), postFixture(2)];
    const {queryClient, socket, api} = setUp({
      'GET /api/v1/feed': () => json({items: fresh, nextCursor: null})
    });
    queryClient.setQueryData(home, feed({items: postsFixture(2, 3), nextCursor: null}));
    keepShown(
      new InfiniteQueryObserver(queryClient, {...feedQuery({kind: 'home'}), staleTime: Infinity})
    );
    queryClient.setQueryData(designFeed, feed({items: postsFixture(1, 1), nextCursor: null}));
    queryClient.setQueryData<FeedPageData>(latestHome, {items: [], nextCursor: null});
    queryClient.setQueryData(postKeys.detail(postId(7)), postFixture(7));
    queryClient.setQueryData(commentKeys.list(postId(7)), {pages: [], pageParams: []});
    queryClient.setQueryData(notificationKeys.unreadCounts(), {notifications: 0, chat: 0});
    queryClient.setQueryData(groupKeys.mine, {items: [], nextCursor: null});

    socket.send('resync', {});
    await settle();

    expect(api.calls('GET /api/v1/feed')).toHaveLength(1);
    expect(posts(queryClient, home).map(post => post.id)).toEqual([postId(3), postId(2)]);
    expect(posts(queryClient, home)[0]?.commentCount).toBe(9);
    for (const key of [
      designFeed,
      latestHome,
      postKeys.detail(postId(7)),
      commentKeys.list(postId(7)),
      notificationKeys.unreadCounts(),
      groupKeys.mine
    ]) {
      expect(isInvalidated(queryClient, key)).toBe(true);
    }
  });
});

it('stops routing events when asked', async () => {
  const {queryClient, socket, stop} = setUp();
  queryClient.setQueryData(home, feed({items: postsFixture(2, 2), nextCursor: null}));
  stop();

  socket.send('post.deleted', {postId: postId(2), groupId: design.id});
  await settle();

  expect(posts(queryClient, home)).toHaveLength(2);
});

