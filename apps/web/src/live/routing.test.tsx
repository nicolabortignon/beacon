import type {Comment, Page, GroupSummary, Post} from '@beacon/core';
import {
  createRealtimeClient,
  type ReactionsChangedData,
  type RealtimeClient
} from '@beacon/realtime';
import {
  InfiniteQueryObserver,
  MutationObserver,
  type QueryClient,
  QueryClientProvider,
  type QueryKey,
  QueryObserver
} from '@tanstack/react-query';
import {act, renderHook, waitFor} from '@testing-library/react';
import type {ReactNode} from 'react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  ACKNOWLEDGE_MUTATION_KEY,
  announcementKeys,
  pendingAnnouncementsQuery
} from '../lib/announcements';
import {groupKeys} from '../lib/groups';
import {notificationKeys} from '../lib/notifications';
import {
  type FeedData,
  type FeedPageData,
  feedKey,
  feedQuery,
  latestPostsQuery,
  postKeys,
  postQuery
} from '../lib/posts';
import {createQueryClient} from '../lib/queryClient';
import {sessionQueryKey} from '../lib/session';
import {
  commentKeys,
  commentMutationKeys,
  type CommentsData,
  commentsQuery,
  type RepliesData
} from '../posts/engagement/comments/commentsCache';
import {sendComment} from '../posts/engagement/comments/sendComment';
import {patchCachedPost} from '../posts/engagement/postCache';
import {useReaction} from '../posts/engagement/useReaction';
import {announcementFixture, pendingFixture} from '../test/announcementFixtures';
import {
  commentFixture,
  commentsPageFixture,
  pollFixture,
  pollOptionsFixture,
  postReactionsFixture,
  reactionsFixture
} from '../test/engagementFixtures';
import {latestSocket} from '../test/fakeWebSocket';
import {
  admin,
  design,
  everyone,
  groupRefOf,
  groupSummaryOf,
  leadership,
  member,
  noReactionsFixture,
  owner,
  postFixture,
  postId,
  postsFixture,
  sessionFor,
  summaryOf
} from '../test/fixtures';
import {
  json,
  type MockApi,
  type MockRoutes,
  mockApi,
  postWithFaces,
  reactorFaces,
  viewerFaces
} from '../test/mockApi';
import {LIVE_REFETCH_SPREAD_MS, routeLiveEvents} from './routing';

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

/**
 * A live connection whose events are routed into a fresh query client, as the owner. Refetches
 * wait `random()` of their spread: none, unless a test says otherwise.
 */
function setUp(routes: MockRoutes = {}, {random = () => 0}: {random?: () => number} = {}): SetUp {
  const api = mockApi({routes});
  const queryClient = createQueryClient({maxRetries: 0});
  const client = createRealtimeClient({baseUrl: 'http://localhost:3000', auth: {kind: 'cookie'}});
  const stop = routeLiveEvents(client, queryClient, {readerId: owner.id, random});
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

/** A promise the test settles by hand: an answer still on its way. */
function deferred<T = void>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return {promise, resolve};
}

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
  it('fetches an edited post on screen and puts it in its place, even when pinned', async () => {
    const edited = postFixture(2, {body: 'Edited', pinned: true, editedAt: '2027-01-01T12:00:00Z'});
    const {queryClient, socket, api} = setUp({'GET /api/v1/posts/:id': () => json(edited)});
    queryClient.setQueryData(
      designFeed,
      feed({pinned: [], items: postsFixture(3, 3), nextCursor: null})
    );
    keepShown(
      new InfiniteQueryObserver(queryClient, {
        ...feedQuery({kind: 'group', groupId: design.id}),
        staleTime: Infinity
      })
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

  it('only marks an edited post that’s off screen, to be fetched when next shown', async () => {
    const {queryClient, socket, api} = setUp({'GET /api/v1/posts/:id': () => json(postFixture(2))});
    queryClient.setQueryData(home, feed({items: postsFixture(3, 3), nextCursor: null}));
    queryClient.setQueryData(postKeys.detail(postId(2)), postFixture(2));

    socket.send('post.updated', {postId: postId(2), groupId: design.id});
    await settle();

    expect(api.calls('GET /api/v1/posts/:id')).toHaveLength(0);
    expect(isInvalidated(queryClient, home)).toBe(true);
    expect(isInvalidated(queryClient, postKeys.detail(postId(2)))).toBe(true);
  });

  it('doesn’t ask about a post the tab hasn’t got', async () => {
    const {socket, api} = setUp({'GET /api/v1/posts/:id': () => json(postFixture(2))});

    socket.send('post.updated', {postId: postId(2), groupId: design.id});
    await settle();

    expect(api.calls('GET /api/v1/posts/:id')).toHaveLength(0);
  });

  it('takes a deleted post out of every feed', async () => {
    const {queryClient, socket} = setUp();
    queryClient.setQueryData(home, feed({items: postsFixture(3, 3), nextCursor: null}));
    queryClient.setQueryData<FeedPageData>(latestHome, {
      items: postsFixture(3, 3),
      nextCursor: null
    });

    socket.send('post.deleted', {postId: postId(2), groupId: design.id});
    await settle();

    expect(posts(queryClient, home).map(post => post.id)).toEqual([postId(3), postId(1)]);
    expect(queryClient.getQueryData<FeedPageData>(latestHome)?.items).toHaveLength(2);
  });
});

it('takes a deleted post away once when the stream sends it twice', async () => {
  const {queryClient, socket} = setUp();
  queryClient.setQueryData(home, feed({items: postsFixture(3, 3), nextCursor: null}));

  socket.send('post.deleted', {postId: postId(2), groupId: design.id});
  socket.send('post.deleted', {postId: postId(2), groupId: design.id});
  await settle();

  expect(posts(queryClient, home).map(post => post.id)).toEqual([postId(3), postId(1)]);
});

describe('counts', () => {
  const post = postFixture(1, {
    commentCount: 2,
    seenCount: 1,
    reactions: postReactionsFixture({like: 1}, 'like'),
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

  it('keeps the seen-by count up to date', async () => {
    const {queryClient, socket} = seeded();

    socket.send('seen.changed', {postId: post.id, groupId: design.id, seenCount: 5});
    await settle();

    expect(cached(queryClient).seenCount).toBe(5);
    expect(queryClient.getQueryData<Post>(postKeys.detail(post.id))?.seenCount).toBe(5);
  });

  it('only changes the seen-by count for readers who can’t see who', async () => {
    const {queryClient, socket, api} = seeded({'GET /api/v1/posts/:id': () => json(post)});
    keepShown(new QueryObserver(queryClient, {...postQuery(post.id), staleTime: Infinity}));

    socket.send('seen.changed', {postId: post.id, groupId: design.id, seenCount: 5});
    await settle();

    expect(cached(queryClient).seenCount).toBe(5);
    expect(api.calls('GET /api/v1/posts/:id')).toHaveLength(0);
  });

  describe('for readers who may see who', () => {
    // The post's author, whose "Seen by" shows the last people to see it.
    const authored = postWithFaces(1, {author: summaryOf(owner)});
    const seenAgain: Post = {
      ...authored,
      seenCount: 58,
      recentlySeenBy: [summaryOf(member), ...viewerFaces().slice(0, 2)]
    };

    function shown({random}: {random?: () => number} = {}) {
      const setup = setUp({'GET /api/v1/posts/:id': () => json(seenAgain)}, {random});
      setup.queryClient.setQueryData(home, feed({items: [authored], nextCursor: null}));
      keepShown(
        new InfiniteQueryObserver(setup.queryClient, {
          ...feedQuery({kind: 'home'}),
          staleTime: Infinity
        })
      );
      return setup;
    }

    it('fetches the post again when its count changes, so its faces follow', async () => {
      const {queryClient, socket, api} = shown();

      socket.send('seen.changed', {postId: authored.id, groupId: design.id, seenCount: 58});
      await settle();

      expect(api.calls('GET /api/v1/posts/:id')).toHaveLength(1);
      expect(posts(queryClient, home)[0]).toEqual(seenAgain);
    });

    it('spreads the fetch over a few seconds, one for a burst of views', async () => {
      vi.useFakeTimers({shouldAdvanceTime: true});
      try {
        const {queryClient, socket, api} = shown({random: () => 0.5});
        const wait = LIVE_REFETCH_SPREAD_MS.content / 2;

        socket.send('seen.changed', {postId: authored.id, groupId: design.id, seenCount: 57 + 1});
        socket.send('seen.changed', {postId: authored.id, groupId: design.id, seenCount: 57 + 2});
        // The count shows at once; the faces come with the fetch.
        await act(() => vi.advanceTimersByTimeAsync(wait - 100));
        expect(posts(queryClient, home)[0]?.seenCount).toBe(59);
        expect(api.calls('GET /api/v1/posts/:id')).toHaveLength(0);
        await act(() => vi.advanceTimersByTimeAsync(200));

        expect(api.calls('GET /api/v1/posts/:id')).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('asks for nothing when the count is the one it shows, as when the stream repeats', async () => {
      const {socket, api} = shown();

      socket.send('seen.changed', {postId: authored.id, groupId: design.id, seenCount: 57});
      await settle();

      expect(api.calls('GET /api/v1/posts/:id')).toHaveLength(0);
    });

    it('only marks the post when it’s off screen, to be fetched when next shown', async () => {
      const {queryClient, socket, api} = setUp({'GET /api/v1/posts/:id': () => json(seenAgain)});
      queryClient.setQueryData(postKeys.detail(authored.id), authored);

      socket.send('seen.changed', {postId: authored.id, groupId: design.id, seenCount: 58});
      await settle();

      expect(api.calls('GET /api/v1/posts/:id')).toHaveLength(0);
      expect(queryClient.getQueryData<Post>(postKeys.detail(authored.id))?.seenCount).toBe(58);
      expect(isInvalidated(queryClient, postKeys.detail(authored.id))).toBe(true);
    });
  });

  it('keeps reactions up to date, with the reader’s own', async () => {
    const {queryClient, socket} = seeded();

    socket.send('reactions.changed', {
      postId: post.id,
      commentId: null,
      groupId: design.id,
      counts: reactionsFixture({like: 2, love: 3}).counts,
      total: 5,
      recent: []
    });
    await settle();

    expect(cached(queryClient).reactions).toEqual(postReactionsFixture({like: 2, love: 3}, 'like'));
  });

  it('replaces a post’s faces with the last reactors the stream sends', async () => {
    const {queryClient, socket} = seeded();
    const recent = reactorFaces();

    socket.send('reactions.changed', {
      postId: post.id,
      commentId: null,
      groupId: design.id,
      counts: reactionsFixture({like: 2, love: 1}).counts,
      total: 3,
      recent
    });
    await settle();

    expect(cached(queryClient).reactions).toEqual(
      postReactionsFixture({like: 2, love: 1}, 'like', recent)
    );
    expect(queryClient.getQueryData<Post>(postKeys.detail(post.id))?.reactions.recent).toEqual(
      recent
    );
  });

  it('leaves a post’s faces alone when the stream sends none, as an older server', async () => {
    const recent = reactorFaces();
    const {queryClient, socket} = setUp();
    const withFaces = {...post, reactions: postReactionsFixture({like: 1}, 'like', recent)};
    queryClient.setQueryData(home, feed({items: [withFaces], nextCursor: null}));

    const older: Omit<ReactionsChangedData, 'recent'> = {
      postId: post.id,
      commentId: null,
      groupId: design.id,
      counts: reactionsFixture({like: 2}).counts,
      total: 2
    };
    socket.send('reactions.changed', older as ReactionsChangedData);
    await settle();

    expect(cached(queryClient).reactions).toEqual(postReactionsFixture({like: 2}, 'like', recent));
  });

  it('keeps a count that arrives while more posts are loading', async () => {
    const more = deferred();
    const {queryClient, socket} = setUp({
      'GET /api/v1/feed': async ({url}) => {
        await more.promise;
        return json({items: [postFixture(0)], nextCursor: null, cursor: url.search});
      }
    });
    queryClient.setQueryData(home, feed({items: [post], nextCursor: 'cursor-1'}));
    const observer = new InfiniteQueryObserver(queryClient, {
      ...feedQuery({kind: 'home'}),
      staleTime: Infinity
    });
    keepShown(observer);
    void observer.fetchNextPage();
    await settle();

    socket.send('reactions.changed', {
      postId: post.id,
      commentId: null,
      groupId: design.id,
      counts: reactionsFixture({like: 6}).counts,
      total: 6,
      recent: []
    });
    await settle();
    more.resolve();
    await settle();

    expect(posts(queryClient, home).map(item => item.id)).toEqual([post.id, postId(0)]);
    expect(cached(queryClient).reactions.total).toBe(6);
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
            feed({items: [{...post, reactions: {...post.reactions, ...summary}}], nextCursor: null})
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
      total: 4,
      recent: []
    });
    await settle();

    expect(cached(queryClient).reactions).toEqual(postReactionsFixture({love: 1}, 'love'));
  });

  describe('once the reader’s own reaction has settled', () => {
    /** The reader reacts with Love; the server answers with `answer` once `reply` resolves. */
    function reacting(answer: ReturnType<typeof reactionsFixture>) {
      const reply = deferred();
      const setup = seeded({
        'PUT /api/v1/posts/:id/reaction': async () => {
          await reply.promise;
          return json(answer);
        },
        'GET /api/v1/posts/:id': () =>
          json({...post, reactions: reactionsFixture({like: 1, love: 1, celebrate: 1}, 'love')})
      });
      const {queryClient} = setup;
      keepShown(new QueryObserver(queryClient, {...postQuery(post.id), staleTime: Infinity}));
      const {result} = renderHook(
        () =>
          useReaction({kind: 'post', id: post.id}, cached(queryClient).reactions, summary =>
            patchCachedPost(queryClient, post.id, current => ({
              ...current,
              reactions: {...current.reactions, ...summary}
            }))
          ),
        {
          wrapper: ({children}: {children: ReactNode}) => (
            <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
          )
        }
      );
      act(() => result.current('love'));
      return {...setup, reply};
    }

    it('fetches the post when the stream said something else meanwhile', async () => {
      // Someone celebrated while the answer was on its way, after the server read it.
      const answer = reactionsFixture({like: 1, love: 1}, 'love');
      const {queryClient, socket, api, reply} = reacting(answer);
      await settle();
      socket.send('reactions.changed', {
        postId: post.id,
        commentId: null,
        groupId: design.id,
        counts: reactionsFixture({like: 1, love: 1, celebrate: 1}).counts,
        total: 3,
        recent: []
      });
      await settle();
      expect(api.calls('GET /api/v1/posts/:id')).toHaveLength(0);

      reply.resolve();

      // The refetch runs after the settled reaction, a few tasks later: on a busy machine, more
      // than one short settle.
      await waitFor(() => expect(api.calls('GET /api/v1/posts/:id')).toHaveLength(1));
      await waitFor(() =>
        expect(cached(queryClient).reactions).toEqual(
          reactionsFixture({like: 1, love: 1, celebrate: 1}, 'love')
        )
      );
    });

    it('fetches the post when the stream’s faces differ, even with the same counts', async () => {
      // Theo reacted again (changing his reaction) after the server read the answer: the same
      // counts, with him first.
      const answer = postReactionsFixture({like: 1, love: 1}, 'love', [
        summaryOf(owner),
        summaryOf(member)
      ]);
      const {socket, api, reply} = reacting(answer);
      await settle();
      socket.send('reactions.changed', {
        postId: post.id,
        commentId: null,
        groupId: design.id,
        counts: reactionsFixture({like: 1, love: 1}).counts,
        total: 2,
        recent: [summaryOf(member), summaryOf(owner)]
      });

      reply.resolve();
      await settle();

      expect(api.calls('GET /api/v1/posts/:id')).toHaveLength(1);
    });

    it('asks for nothing when the stream’s faces and counts are the answer’s', async () => {
      const recent = [summaryOf(owner), summaryOf(member)];
      const {queryClient, socket, api, reply} = reacting(
        postReactionsFixture({like: 1, love: 1}, 'love', recent)
      );
      await settle();
      socket.send('reactions.changed', {
        postId: post.id,
        commentId: null,
        groupId: design.id,
        counts: reactionsFixture({like: 1, love: 1}).counts,
        total: 2,
        recent
      });

      reply.resolve();
      await settle();

      expect(api.calls('GET /api/v1/posts/:id')).toHaveLength(0);
      expect(cached(queryClient).reactions.recent).toEqual(recent);
    });

    it('asks for nothing when the stream only echoed it', async () => {
      const {socket, api, reply} = reacting(reactionsFixture({like: 1, love: 1}, 'love'));
      await settle();
      socket.send('reactions.changed', {
        postId: post.id,
        commentId: null,
        groupId: design.id,
        counts: reactionsFixture({like: 1, love: 1}).counts,
        total: 2,
        recent: []
      });

      reply.resolve();
      await settle();

      expect(api.calls('GET /api/v1/posts/:id')).toHaveLength(0);
    });
  });

  it('checks the comment count once the reader’s own comment has gone out', async () => {
    const reply = deferred();
    const {queryClient, socket, api} = seeded({
      'POST /api/v1/posts/:id/comments': async () => {
        await reply.promise;
        return json(commentFixture(9, {postId: post.id, author: summaryOf(owner)}), {
          status: 201
        });
      },
      'GET /api/v1/posts/:id': () => json({...post, commentCount: 4})
    });
    keepShown(new QueryObserver(queryClient, {...postQuery(post.id), staleTime: Infinity}));
    void sendComment(queryClient, {
      postId: post.id,
      parentId: null,
      author: summaryOf(owner),
      body: 'Mine',
      idempotencyKey: 'k'.repeat(32)
    });
    await settle();
    expect(cached(queryClient).commentCount).toBe(3);

    // Someone else's comment, counted by the server with the reader's: the 3 shown here only
    // knows about the reader's.
    socket.send('comment.created', {
      commentId: commentFixture(8).id,
      postId: post.id,
      groupId: design.id,
      parentId: null,
      authorId: member.id,
      commentCount: 4
    });
    await settle();
    expect(cached(queryClient).commentCount).toBe(3);

    reply.resolve();
    await settle();

    expect(api.calls('GET /api/v1/posts/:id')).toHaveLength(1);
    expect(cached(queryClient).commentCount).toBe(4);
  });

  it('keeps a poll’s votes up to date, with the reader’s own', async () => {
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
    await settle();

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

    it('takes a deleted comment away, and counts it', async () => {
      const {queryClient, socket} = withComments([commentFixture(1), commentFixture(2)]);

      socket.send('comment.deleted', {
        commentId: commentFixture(1).id,
        postId: post.id,
        groupId: design.id,
        commentCount: 1,
        removedByModerator: false
      });
      await settle();

      const data = queryClient.getQueryData<CommentsData>(commentKeys.list(post.id))!;
      expect(data.pages[0]?.items.map(comment => comment.id)).toEqual([commentFixture(2).id]);
      expect(data.pages[0]?.total).toBe(1);
      expect(cached(queryClient).commentCount).toBe(1);
    });

    it('keeps a deleted comment gone when a refetch of the thread was on its way', async () => {
      const checking = deferred();
      let checks = 0;
      const {queryClient, socket, api} = withComments([commentFixture(1), commentFixture(2)], {
        'GET /api/v1/posts/:id/comments': async () => {
          checks += 1;
          if (checks > 1) return json(commentsPageFixture([commentFixture(2)]));
          // Read before the deletion.
          await checking.promise;
          return json(commentsPageFixture([commentFixture(1), commentFixture(2)]));
        }
      });
      keepShown(
        new InfiniteQueryObserver(queryClient, {...commentsQuery(post.id), staleTime: Infinity})
      );
      void queryClient.refetchQueries({queryKey: commentKeys.list(post.id)});
      await settle();

      socket.send('comment.deleted', {
        commentId: commentFixture(1).id,
        postId: post.id,
        groupId: design.id,
        commentCount: 1,
        removedByModerator: false
      });
      await settle();
      checking.resolve();
      await settle();

      const data = queryClient.getQueryData<CommentsData>(commentKeys.list(post.id))!;
      expect(data.pages[0]?.items.map(comment => comment.id)).toEqual([commentFixture(2).id]);
      // The refetch it cancelled was made again.
      expect(api.calls('GET /api/v1/posts/:id/comments')).toHaveLength(2);
    });

    it('turns a comment a moderator removed into its tombstone, keeping its replies', async () => {
      const removed = commentFixture(1, {replyCount: 2, reactions: reactionsFixture({like: 3})});
      const {queryClient, socket} = withComments([removed, commentFixture(2)]);
      const replies = {
        pages: [commentsPageFixture([commentFixture(3, {parentId: removed.id})])],
        pageParams: [null]
      };
      queryClient.setQueryData(commentKeys.replies(removed.id), replies);

      socket.send('comment.deleted', {
        commentId: removed.id,
        postId: post.id,
        groupId: design.id,
        commentCount: 3,
        removedByModerator: true
      });
      await settle();

      const data = queryClient.getQueryData<CommentsData>(commentKeys.list(post.id))!;
      expect(data.pages[0]?.items.map(comment => comment.id)).toEqual([
        removed.id,
        commentFixture(2).id
      ]);
      expect(data.pages[0]?.items[0]).toEqual({
        ...removed,
        body: '',
        editedAt: null,
        reactions: noReactionsFixture(),
        viewer: {canEdit: false, canDelete: false, canReply: false, canReact: false},
        removedByModerator: true
      });
      // The list still shows it, so its count doesn't move; the post's does, as the server says.
      expect(data.pages[0]?.total).toBe(2);
      expect(cached(queryClient).commentCount).toBe(3);
      expect(queryClient.getQueryData(commentKeys.replies(removed.id))).toEqual(replies);
    });

    it('turns a removed comment into its tombstone once when the stream sends it twice', async () => {
      const {queryClient, socket} = withComments([commentFixture(1), commentFixture(2)]);
      const removal = {
        commentId: commentFixture(1).id,
        postId: post.id,
        groupId: design.id,
        commentCount: 1,
        removedByModerator: true
      };

      socket.send('comment.deleted', removal);
      socket.send('comment.deleted', removal);
      await settle();

      const data = queryClient.getQueryData<CommentsData>(commentKeys.list(post.id))!;
      expect(data.pages[0]?.items.map(comment => comment.removedByModerator)).toEqual([
        true,
        false
      ]);
      expect(cached(queryClient).commentCount).toBe(1);
    });

    it('counts a deletion once when the stream sends it twice', async () => {
      const {queryClient, socket} = withComments([commentFixture(1), commentFixture(2)]);
      const deleted = {
        commentId: commentFixture(1).id,
        postId: post.id,
        groupId: design.id,
        commentCount: 1,
        removedByModerator: false
      };

      socket.send('comment.deleted', deleted);
      socket.send('comment.deleted', deleted);
      await settle();

      const data = queryClient.getQueryData<CommentsData>(commentKeys.list(post.id))!;
      expect(data.pages[0]?.items.map(comment => comment.id)).toEqual([commentFixture(2).id]);
      expect(data.pages[0]?.total).toBe(1);
      expect(cached(queryClient).commentCount).toBe(1);
    });

    it('doesn’t load a comment it already lists again, when the stream replays it', async () => {
      const {queryClient, socket} = withComments([commentFixture(1), commentFixture(2)]);

      socket.send('comment.created', {
        commentId: commentFixture(2).id,
        postId: post.id,
        groupId: design.id,
        parentId: null,
        authorId: member.id,
        commentCount: 2
      });
      await settle();

      expect(isInvalidated(queryClient, commentKeys.list(post.id))).toBe(false);
      expect(cached(queryClient).commentCount).toBe(2);
    });

    it('takes a deleted reply away from its thread and its comment’s reply count', async () => {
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
        commentCount: 1,
        removedByModerator: false
      });
      await settle();

      expect(
        queryClient.getQueryData<RepliesData>(commentKeys.replies(parent.id))?.pages[0]?.items
      ).toEqual([]);
      expect(
        queryClient.getQueryData<CommentsData>(commentKeys.list(post.id))?.pages[0]?.items[0]
          ?.replyCount
      ).toBe(0);
    });

    it('leaves a comment the reader is deleting here to the deletion', async () => {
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
        commentCount: 1,
        removedByModerator: false
      });
      await settle();

      const data = queryClient.getQueryData<CommentsData>(commentKeys.list(post.id))!;
      expect(data.pages[0]?.items).toHaveLength(2);
      expect(cached(queryClient).commentCount).toBe(2);
    });

    it('gives a comment no faces, whatever the stream sends', async () => {
      const {queryClient, socket} = withComments([commentFixture(1)]);

      socket.send('reactions.changed', {
        postId: post.id,
        commentId: commentFixture(1).id,
        groupId: design.id,
        counts: reactionsFixture({funny: 1}).counts,
        total: 1,
        recent: reactorFaces()
      });
      await settle();

      expect(
        queryClient.getQueryData<CommentsData>(commentKeys.list(post.id))?.pages[0]?.items[0]
          ?.reactions
      ).toEqual(reactionsFixture({funny: 1}));
      expect(cached(queryClient).reactions).toEqual(post.reactions);
    });

    it('updates a comment’s reactions, with the reader’s own', async () => {
      const {queryClient, socket} = withComments([
        commentFixture(1, {reactions: reactionsFixture({funny: 1}, 'funny')})
      ]);

      socket.send('reactions.changed', {
        postId: post.id,
        commentId: commentFixture(1).id,
        groupId: design.id,
        counts: reactionsFixture({funny: 2}).counts,
        total: 2,
        recent: null
      });
      await settle();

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

describe('leaving a group', () => {
  const left = (role: null = null, groupId = design.id) =>
    latestSocket().send('membership.changed', {groupId, role});

  function seededGroup(groupId: string) {
    const setup = setUp();
    const inGroup = postFixture(5, {group: {id: groupId, name: 'G', privacy: 'closed'}});
    const elsewhere = postFixture(4, {group: groupRefOf(everyone)});
    setup.queryClient.setQueryData(home, feed({items: [inGroup, elsewhere], nextCursor: null}));
    setup.queryClient.setQueryData(
      feedKey({kind: 'group', groupId}),
      feed({items: [inGroup], nextCursor: null})
    );
    return setup;
  }

  it('forgets a closed group’s posts everywhere', async () => {
    const {queryClient} = seededGroup(leadership.id);
    queryClient.setQueryData(groupKeys.detail(leadership.id), leadership);

    left(null, leadership.id);
    await settle();

    expect(posts(queryClient, home).map(post => post.id)).toEqual([postId(4)]);
    const leadershipFeed = feedKey({kind: 'group', groupId: leadership.id});
    expect(queryClient.getQueryData(leadershipFeed)).toBeUndefined();
  });

  it('keeps a closed group’s posts in its own feed for an owner or admin, who reads every group', async () => {
    const {queryClient} = seededGroup(leadership.id);
    queryClient.setQueryData(groupKeys.detail(leadership.id), leadership);
    queryClient.setQueryData(sessionQueryKey, sessionFor(admin));

    left(null, leadership.id);
    await settle();

    expect(posts(queryClient, home).map(post => post.id)).toEqual([postId(4)]);
    expect(posts(queryClient, feedKey({kind: 'group', groupId: leadership.id}))).toHaveLength(1);
  });

  it('keeps an open group’s posts in its own feed, which anyone may read', async () => {
    const {queryClient} = seededGroup(design.id);
    queryClient.setQueryData(groupKeys.detail(design.id), design);

    left();
    await settle();

    expect(posts(queryClient, home).map(post => post.id)).toEqual([postId(4)]);
    expect(posts(queryClient, designFeed)).toHaveLength(1);
  });

  it('counts a group it knows nothing about as not readable', async () => {
    const {queryClient} = seededGroup(design.id);

    left();
    await settle();

    expect(queryClient.getQueryData(designFeed)).toBeUndefined();
  });
});

describe('announcements', () => {
  it('has the pending list and all announcements checked again when one is published', async () => {
    const {queryClient, socket, api} = setUp({
      'GET /api/v1/announcements/pending': () =>
        json(pendingFixture([announcementFixture(2)]))
    });
    queryClient.setQueryData(announcementKeys.pending(), pendingFixture([]));
    queryClient.setQueryData(announcementKeys.list(), {pages: [], pageParams: []});
    keepShown(new QueryObserver(queryClient, {...pendingAnnouncementsQuery, staleTime: Infinity}));

    socket.send('announcement.published', {
      announcementId: announcementFixture(2).id,
      postId: postId(2),
      groupId: everyone.id
    });
    await settle();

    expect(api.calls('GET /api/v1/announcements/pending')).toHaveLength(1);
    expect(queryClient.getQueryData(announcementKeys.pending())).toEqual(
      pendingFixture([announcementFixture(2)])
    );
    expect(isInvalidated(queryClient, announcementKeys.list())).toBe(true);
  });

  it('has everything about announcements checked again when one ends', async () => {
    const {queryClient, socket} = setUp();
    queryClient.setQueryData(announcementKeys.detail('a1'), announcementFixture(1));

    socket.send('announcement.ended', {
      announcementId: 'a1',
      postId: postId(1),
      groupId: everyone.id,
      reason: 'ended'
    });
    await settle();

    expect(isInvalidated(queryClient, announcementKeys.detail('a1'))).toBe(true);
  });

  it('leaves the pending list alone while the reader is acknowledging one here', async () => {
    const {queryClient, socket} = setUp();
    queryClient.setQueryData(announcementKeys.pending(), pendingFixture([announcementFixture(2)]));
    const acknowledging = new MutationObserver(queryClient, {
      mutationKey: ACKNOWLEDGE_MUTATION_KEY,
      mutationFn: () => new Promise(() => {})
    });
    void acknowledging.mutate();

    socket.send('announcement.acknowledged', {announcementId: announcementFixture(2).id});
    await settle();

    expect(isInvalidated(queryClient, announcementKeys.pending())).toBe(false);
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

