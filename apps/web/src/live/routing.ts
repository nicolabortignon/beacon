import type {GroupSummary, Page, Poll, Post, ReactionSummary} from '@beacon/core';
import type {PollChangedData, RealtimeClient, ReactionCounts} from '@beacon/realtime';
import type {QueryClient, QueryKey} from '@tanstack/react-query';
import type {ReactionTarget} from '../lib/engagementApi';
import {groupKeys} from '../lib/groups';
import {notificationKeys} from '../lib/notifications';
import {
  forgetPost,
  latestPostsQuery,
  postKeys,
  postQuery,
  refreshShownPosts
} from '../lib/posts';
import {
  commentKeys,
  type CommentsData,
  commentRemoved,
  findCachedComment,
  isDeletingComment,
  isPendingComment,
  patchComment,
  removeComment,
  type RepliesData
} from '../posts/engagement/comments/commentsCache';
import {focusAfterRemoving} from '../posts/engagement/comments/focusAfterRemoving';
import {patchCachedPost, postFilters} from '../posts/engagement/postCache';
import {isReactionPending} from '../posts/engagement/useReaction';

/**
 * The longest a tab waits before refetching for an event, in milliseconds. Each tab waits a random
 * part of it, so that the tabs of everyone an event reached (a post in the company group reaches
 * every tab) don't all ask at once; events that arrive meanwhile are handled by the same refetch.
 * Events about the reader alone need no spreading, only gathering.
 */
export const LIVE_REFETCH_SPREAD_MS = {
  /** Checking feeds for new posts: the notice can take a moment. */
  newPosts: 2_000,
  /** Loading a post or open comments again. */
  content: 1_000,
  /** Notifications and groups, for the reader's own events. */
  personal: 200
} as const;

/** `GET /groups?scope=mine` lists every group the reader is in, up to this many. */
const MY_GROUPS_LIMIT = 500;

export interface LiveRoutingOptions {
  /** The signed-in person: their own new posts and comments are shown by this tab already. */
  readerId: string;
  /** Random numbers in [0, 1), for spreading refetches. `Math.random` by default. */
  random?: () => number;
}

/**
 * Keeps the query cache in step with the realtime stream: each event updates the counts it carries
 * where the post or comment is cached, or has what it's about loaded again (events carry IDs, not
 * content). Nothing moves under the reader: new posts wait behind the feed's "New posts" notice,
 * new comments join the end of an open thread, and a post or comment that's deleted takes focus
 * along to its neighbour if it had it. After a `resync`, everything on screen is refreshed.
 * Returns a function that stops routing.
 */
export function routeLiveEvents(
  client: RealtimeClient,
  queryClient: QueryClient,
  {readerId, random = Math.random}: LiveRoutingOptions
): () => void {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  /** Runs `task` once after a random wait up to `spreadMs`, however often it's asked meanwhile. */
  function soon(key: string, spreadMs: number, task: () => void) {
    if (timers.has(key)) return;
    const wait = Math.floor(random() * spreadMs);
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        task();
      }, wait)
    );
  }

  /** Invalidates `queryKey` soon: queries on screen are fetched again, the rest when next shown. */
  function invalidateSoon(queryKey: QueryKey, spreadMs: number, exact = false) {
    soon(JSON.stringify([queryKey, exact]), spreadMs, () => {
      void queryClient.invalidateQueries({queryKey, exact});
    });
  }

  /** The home feed holds the reader's groups: others' posts aren't news there. */
  function mayBeInHomeFeed(groupId: string): boolean {
    const mine = queryClient.getQueryData<Page<GroupSummary>>(groupKeys.mine);
    const isComplete = mine !== undefined && mine.items.length < MY_GROUPS_LIMIT;
    return !isComplete || mine.items.some(group => group.id === groupId);
  }

  function isPostCached(postId: string): boolean {
    const cache = queryClient.getQueryCache();
    return postFilters(postId).some(filter =>
      cache.findAll(filter).some(query => query.state.data !== undefined)
    );
  }

  /** Fetches a post that changed and puts it where it's cached, in the same place. */
  async function refreshPost(postId: string) {
    let post: Post;
    try {
      post = await queryClient.fetchQuery({...postQuery(postId), staleTime: 0});
    } catch {
      // Gone or unreadable since: `post.deleted` (or the page itself) takes it from here.
      return;
    }
    patchCachedPost(queryClient, postId, () => post);
  }

  function setCommentCount(postId: string, commentCount: number) {
    patchCachedPost(queryClient, postId, post =>
      post.commentCount === commentCount ? post : {...post, commentCount}
    );
  }

  /**
   * Whether the comment `commentId` already shows in the list at `key`, or is one of the reader's
   * on its way there from this tab.
   */
  function isShownHere(key: QueryKey, commentId: string, isMine: boolean): boolean {
    const data = queryClient.getQueryData<CommentsData | RepliesData>(key);
    const items = data?.pages.flatMap(page => page.items) ?? [];
    return items.some(item => item.id === commentId || (isMine && isPendingComment(item)));
  }

  const withCounts = (summary: ReactionSummary, counts: ReactionCounts, total: number) => ({
    ...summary,
    counts: {...counts},
    total
  });

  const stops = [
    client.on('post.created', ({groupId, authorId}) => {
      if (authorId === readerId) return;
      const spread = LIVE_REFETCH_SPREAD_MS.newPosts;
      if (mayBeInHomeFeed(groupId)) {
        invalidateSoon(latestPostsQuery({kind: 'home'}).queryKey, spread);
      }
      invalidateSoon(latestPostsQuery({kind: 'group', groupId}).queryKey, spread);
      // Which hashtags a post has isn't in the event: every hashtag feed on screen checks.
      invalidateSoon(['feed-latest', 'hashtag'], spread);
    }),

    client.on('post.updated', ({postId}) => {
      if (!isPostCached(postId)) return;
      soon(`post:${postId}`, LIVE_REFETCH_SPREAD_MS.content, () => void refreshPost(postId));
    }),

    client.on('post.deleted', ({postId}) => {
      const selector = `article[data-post-id="${CSS.escape(postId)}"]`;
      const article = document.querySelector<HTMLElement>(selector);
      const feed = article?.closest<HTMLElement>('[role="feed"]');
      const articles = [...(feed?.querySelectorAll<HTMLElement>('article') ?? [])];
      const index = article ? articles.indexOf(article) : -1;
      // The post after it, or the one before, or the feed itself.
      const next = articles[index + 1] ?? articles[index - 1] ?? feed;
      removeKeepingFocus(article, next, () =>
        forgetPost(queryClient, postId, {refetchShown: true})
      );
    }),

    client.on('comment.created', ({commentId, postId, parentId, authorId, commentCount}) => {
      setCommentCount(postId, commentCount);
      const list = parentId === null ? commentKeys.list(postId) : commentKeys.replies(parentId);
      if (isShownHere(list, commentId, authorId === readerId)) return;
      const spread = LIVE_REFETCH_SPREAD_MS.content;
      // The post's comments carry each thread's reply count, so a reply has them loaded too.
      invalidateSoon(commentKeys.list(postId), spread, true);
      if (parentId !== null) invalidateSoon(commentKeys.replies(parentId), spread, true);
    }),

    client.on('comment.updated', ({commentId, postId}) => {
      const comment = findCachedComment(queryClient, postId, commentId);
      if (!comment) return;
      const {parentId} = comment;
      const list = parentId === null ? commentKeys.list(postId) : commentKeys.replies(parentId);
      invalidateSoon(list, LIVE_REFETCH_SPREAD_MS.content, true);
    }),

    client.on('comment.deleted', ({commentId, postId, commentCount}) => {
      // The reader's own deletion, here: it takes the comment away and moves focus itself.
      if (isDeletingComment(queryClient, commentId)) return;
      const comment = findCachedComment(queryClient, postId, commentId);
      if (!comment) {
        setCommentCount(postId, commentCount);
        return;
      }
      const item = document.querySelector(`[data-comment-id="${CSS.escape(commentId)}"]`);
      removeKeepingFocus(item, focusAfterRemoving(item), () => {
        removeComment(queryClient, comment);
        commentRemoved(queryClient, comment, {commentCount});
      });
    }),

    client.on('reactions.changed', ({postId, commentId, counts, total}) => {
      const target: ReactionTarget =
        commentId === null ? {kind: 'post', id: postId} : {kind: 'comment', id: commentId};
      // The reader's own change is on its way: its answer brings the counts.
      if (isReactionPending(queryClient, target)) return;
      if (commentId === null) {
        patchCachedPost(queryClient, postId, post => ({
          ...post,
          reactions: withCounts(post.reactions, counts, total)
        }));
        return;
      }
      const comment = findCachedComment(queryClient, postId, commentId);
      if (!comment) return;
      patchComment(queryClient, comment, cached => ({
        ...cached,
        reactions: withCounts(cached.reactions, counts, total)
      }));
    }),

    client.on('poll.changed', data => {
      patchCachedPost(queryClient, data.postId, post =>
        post.poll ? {...post, poll: withVotes(post.poll, data)} : post
      );
    }),

    client.on('seen.changed', ({postId, seenCount}) => {
      patchCachedPost(queryClient, postId, post =>
        post.seenCount === seenCount ? post : {...post, seenCount}
      );
    }),

    client.on('membership.changed', () => {
      const spread = LIVE_REFETCH_SPREAD_MS.personal;
      invalidateSoon(groupKeys.all, spread);
      invalidateSoon(latestPostsQuery({kind: 'home'}).queryKey, spread);
    }),

    client.on('notification.created', () => {
      invalidateSoon(notificationKeys.all, LIVE_REFETCH_SPREAD_MS.personal);
    }),

    client.onResync(() => {
      // What was missed can't be replayed: everything that events keep up to date is refreshed.
      // Feeds on screen are refreshed in place, so they don't move; new posts show in the notice.
      const cache = queryClient.getQueryCache();
      for (const query of cache.findAll({queryKey: ['feed'], type: 'active'})) {
        void refreshShownPosts(queryClient, query.queryKey);
      }
      void queryClient.invalidateQueries({queryKey: ['feed'], type: 'inactive'});
      for (const queryKey of [
        ['feed-latest'],
        postKeys.all,
        ['comments'],
        ['comment-replies'],
        notificationKeys.all,
        groupKeys.all
      ]) {
        void queryClient.invalidateQueries({queryKey});
      }
    })
  ];

  return () => {
    for (const stop of stops) stop();
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  };
}

/** A poll with the votes `poll.changed` says it has now, and the reader's own choices. */
function withVotes(poll: Poll, {options, voterCount, closedAt}: PollChangedData): Poll {
  const votes = new Map(options.map(option => [option.id, option.voteCount]));
  return {
    ...poll,
    options: poll.options.map(option => ({
      ...option,
      voteCount: votes.get(option.id) ?? option.voteCount
    })),
    voterCount,
    closedAt
  };
}

/**
 * Runs `remove`, which takes `element` off the page. If focus was in it, focus moves to `next`
 * once the page has caught up, unless it has found somewhere else to be meanwhile: a post or
 * comment that someone else deleted doesn't leave a keyboard or screen reader user nowhere.
 */
function removeKeepingFocus(
  element: Element | null | undefined,
  next: HTMLElement | null | undefined,
  remove: () => void
) {
  const hadFocus = element?.contains(document.activeElement) ?? false;
  remove();
  if (!hadFocus || !next) return;
  // The cache tells React in a task of its own; the frame after it has the page changed.
  setTimeout(() =>
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) return;
      if (next.isConnected) next.focus();
    })
  );
}
