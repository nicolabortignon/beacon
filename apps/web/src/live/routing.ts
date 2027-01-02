import {
  type Comment,
  commentTombstone,
  type Group,
  type GroupSummary,
  type Page,
  type Poll,
  type Post,
  REACTION_TYPES,
  type ReactionSummary,
  type SessionResponse,
  type UserSummary
} from '@beacon/core';
import type {PollChangedData, RealtimeClient, ReactionCounts} from '@beacon/realtime';
import type {Query, QueryClient, QueryFilters, QueryKey} from '@tanstack/react-query';
import {ACKNOWLEDGE_MUTATION_KEY, announcementKeys} from '../lib/announcements';
import type {ReactionTarget} from '../lib/engagementApi';
import {groupKeys} from '../lib/groups';
import {notificationKeys} from '../lib/notifications';
import {
  type FeedData,
  type FeedPageData,
  forgetGroupPosts,
  forgetPost,
  latestPostsQuery,
  postKeys,
  postQuery,
  refreshShownPosts
} from '../lib/posts';
import {isAdminRole, sessionQueryKey} from '../lib/session';
import {writeOverFetches} from '../posts/engagement/cacheWrites';
import {
  commentFilters,
  commentKeys,
  type CommentsData,
  commentRemoved,
  findCachedComment,
  isDeletingComment,
  isPendingComment,
  listFilter,
  patchComment,
  removeComment,
  type RepliesData
} from '../posts/engagement/comments/commentsCache';
import {focusAfterRemoving} from '../posts/engagement/comments/focusAfterRemoving';
import {
  hasLocalChange,
  localChangeKeys,
  localChangesSettled
} from '../posts/engagement/localChanges';
import {patchCachedPost, postFilters} from '../posts/engagement/postCache';

/**
 * The longest a tab waits before refetching for an event, in milliseconds. Each tab waits a random
 * part of it, so that the tabs of everyone an event reached (a post in the company group reaches
 * every tab, about 1,500 at once in an organisation of 3,000) don't all ask at once; events that
 * arrive meanwhile are handled by the same refetch. Events about the reader alone need no
 * spreading, only gathering.
 */
export const LIVE_REFETCH_SPREAD_MS = {
  /** Checking feeds for new posts: the notice can take a moment. */
  newPosts: 10_000,
  /** Loading a post, open comments or announcements again, for events about a whole group. */
  content: 5_000,
  /** Notifications, groups and announcements, for the reader's own events. */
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
 *
 * Writes land over fetches already on their way, which would otherwise bring older counts back;
 * a refetch that's cancelled for one is made again. Counts the reader is changing here (a comment
 * being sent, a reaction) are left to the change, and checked once it has settled. Only what's on
 * screen is fetched; the rest is marked to be fetched when it's next shown.
 *
 * Returns a function that stops routing.
 */
export function routeLiveEvents(
  client: RealtimeClient,
  queryClient: QueryClient,
  {readerId, random = Math.random}: LiveRoutingOptions
): () => void {
  let isStopped = false;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const checks = new Map<string, () => void>();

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

  /**
   * Writes to the cache over the fetches of `filters` already on their way, and asks again for
   * any refetch it cancels, since that may bring more than the event says (a new comment).
   */
  function writeLive(filters: readonly QueryFilters[], write: () => void): Promise<void> {
    return writeOverFetches(queryClient, filters, write, {redoRefetches: true});
  }

  function patchPost(postId: string, change: (post: Post) => Post): Promise<void> {
    return writeLive(postFilters(postId), () => patchCachedPost(queryClient, postId, change));
  }

  /**
   * While the reader's own change to what `key` names is on its way from this tab, keeps `check`
   * (the latest event's) to run once it has settled, and says so; otherwise says it didn't.
   */
  function checkAfterLocalChange(key: string, check: () => void): boolean {
    if (!hasLocalChange(queryClient, key)) return false;
    const isWaiting = checks.has(key);
    checks.set(key, check);
    if (!isWaiting) {
      void localChangesSettled(queryClient, key).then(() => {
        const run = checks.get(key);
        checks.delete(key);
        if (!isStopped) run?.();
      });
    }
    return true;
  }

  /** The home feed holds the reader's groups: others' posts aren't news there. */
  function mayBeInHomeFeed(groupId: string): boolean {
    const mine = queryClient.getQueryData<Page<GroupSummary>>(groupKeys.mine);
    const isComplete = mine !== undefined && mine.items.length < MY_GROUPS_LIMIT;
    return !isComplete || mine.items.some(group => group.id === groupId);
  }

  /** The queries holding a copy of the post: its own, and the feeds and checks that list it. */
  function queriesWithPost(postId: string): Query[] {
    const cache = queryClient.getQueryCache();
    return postFilters(postId)
      .flatMap(filter => cache.findAll(filter))
      .filter(query => query.state.data !== undefined);
  }

  const isOnScreen = (queries: readonly Query[]) =>
    queries.some(query => query.getObserversCount() > 0);

  /** A cached copy of the post: its own, or the first feed's. */
  function findCachedPost(postId: string): Post | undefined {
    for (const query of queriesWithPost(postId)) {
      const data = query.state.data as Post | FeedData | FeedPageData;
      if ('id' in data) return data;
      const pages = 'pages' in data ? data.pages : [data];
      for (const page of pages) {
        const post = [...(page.pinned ?? []), ...page.items].find(item => item.id === postId);
        if (post) return post;
      }
    }
    return undefined;
  }

  /**
   * Brings a post that changed up to date: fetched (after a spread wait) and put back in its place
   * if it's on screen; otherwise its copies are marked, to be fetched when they're next shown.
   */
  function refreshPost(postId: string) {
    const queries = queriesWithPost(postId);
    if (isOnScreen(queries)) {
      soon(`post:${postId}`, LIVE_REFETCH_SPREAD_MS.content, () => void fetchPost(postId));
      return;
    }
    for (const query of queries) {
      void queryClient.invalidateQueries({queryKey: query.queryKey, exact: true});
    }
  }

  async function fetchPost(postId: string) {
    // It may have gone from the screen during the wait.
    if (!isOnScreen(queriesWithPost(postId))) {
      refreshPost(postId);
      return;
    }
    let post: Post;
    try {
      post = await queryClient.fetchQuery({...postQuery(postId), staleTime: 0});
    } catch {
      // Gone or unreadable since: `post.deleted` (or the page itself) takes it from here.
      return;
    }
    if (!isStopped) await patchPost(postId, () => post);
  }

  function setCommentCount(postId: string, commentCount: number) {
    void patchPost(postId, post =>
      post.commentCount === commentCount ? post : {...post, commentCount}
    );
  }

  /** Once the reader's own comments here have settled: is the count the server's? */
  const checkCommentCount = (postId: string, commentCount: number) => () => {
    const post = findCachedPost(postId);
    if (post && post.commentCount !== commentCount) refreshPost(postId);
  };

  /**
   * Whether the comment `commentId` already shows in the list at `key`, or is one of the reader's
   * on its way there from this tab.
   */
  function isShownHere(key: QueryKey, commentId: string, isMine: boolean): boolean {
    const data = queryClient.getQueryData<CommentsData | RepliesData>(key);
    const items = data?.pages.flatMap(page => page.items) ?? [];
    return items.some(item => item.id === commentId || (isMine && isPendingComment(item)));
  }

  const listOf = ({postId, parentId}: Pick<Comment, 'postId' | 'parentId'>) =>
    parentId === null ? commentKeys.list(postId) : commentKeys.replies(parentId);

  /**
   * Invalidates announcement queries soon, except the pending list while the reader is
   * acknowledging one here: its banner stays, showing progress, until the server answers, and the
   * acknowledgement checks the list again when it settles.
   */
  function invalidateAnnouncements(queryKey: QueryKey, spreadMs: number) {
    soon(`announcements:${JSON.stringify(queryKey)}`, spreadMs, () => {
      invalidateAnnouncementsNow(queryKey);
    });
  }

  function invalidateAnnouncementsNow(queryKey: QueryKey) {
    const isAcknowledging = queryClient.isMutating({mutationKey: ACKNOWLEDGE_MUTATION_KEY}) > 0;
    const pendingKey = JSON.stringify(announcementKeys.pending());
    void queryClient.invalidateQueries({
      queryKey,
      predicate: query => !(isAcknowledging && JSON.stringify(query.queryKey) === pendingKey)
    });
  }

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

    client.on('post.updated', ({postId}) => refreshPost(postId)),

    client.on('post.deleted', ({postId}) => {
      const selector = `article[data-post-id="${CSS.escape(postId)}"]`;
      const article = document.querySelector<HTMLElement>(selector);
      const feed = article?.closest<HTMLElement>('[role="feed"]');
      const articles = [...(feed?.querySelectorAll<HTMLElement>('article') ?? [])];
      const index = article ? articles.indexOf(article) : -1;
      // The post after it, or the one before, or the feed itself.
      const next = articles[index + 1] ?? articles[index - 1] ?? feed;
      void removeKeepingFocus(article, next, () =>
        writeLive(postFilters(postId), () =>
          forgetPost(queryClient, postId, {refetchShown: true})
        )
      );
    }),

    client.on('comment.created', ({commentId, postId, parentId, authorId, commentCount}) => {
      const changing = localChangeKeys.comments(postId);
      if (!checkAfterLocalChange(changing, checkCommentCount(postId, commentCount))) {
        setCommentCount(postId, commentCount);
      }
      const list = listOf({postId, parentId});
      if (isShownHere(list, commentId, authorId === readerId)) return;
      const spread = LIVE_REFETCH_SPREAD_MS.content;
      // The post's comments carry each thread's reply count, so a reply has them loaded too.
      invalidateSoon(commentKeys.list(postId), spread, true);
      if (parentId !== null) invalidateSoon(commentKeys.replies(parentId), spread, true);
    }),

    client.on('comment.updated', ({commentId, postId}) => {
      const comment = findCachedComment(queryClient, postId, commentId);
      if (comment) invalidateSoon(listOf(comment), LIVE_REFETCH_SPREAD_MS.content, true);
    }),

    client.on('comment.deleted', ({commentId, postId, commentCount, removedByModerator}) => {
      const changing = localChangeKeys.comments(postId);
      const isChangingHere = checkAfterLocalChange(
        changing,
        checkCommentCount(postId, commentCount)
      );
      // The reader's own deletion, here: it takes the comment away and moves focus itself.
      if (isDeletingComment(queryClient, commentId)) return;
      const comment = findCachedComment(queryClient, postId, commentId);
      if (!comment) {
        if (!isChangingHere) setCommentCount(postId, commentCount);
        return;
      }
      if (removedByModerator) {
        // A moderator removed it (Eltanin): its tombstone takes its place, its replies stay, and
        // the lists' counts (which count tombstones) don't move; the post's count does.
        void tombstoneKeepingFocus(commentId, () =>
          writeLive([listFilter(comment)], () => patchComment(queryClient, comment, commentTombstone))
        );
        if (!isChangingHere) setCommentCount(postId, commentCount);
        return;
      }
      const item = document.querySelector(`[data-comment-id="${CSS.escape(commentId)}"]`);
      void removeKeepingFocus(item, focusAfterRemoving(item), () =>
        writeLive(commentFilters(comment), () => {
          // Once only, when the same event comes twice (a replay).
          if (!findCachedComment(queryClient, postId, commentId)) return;
          removeComment(queryClient, comment);
          // The server's count, unless the reader's own comments here are changing it too.
          commentRemoved(queryClient, comment, isChangingHere ? {} : {commentCount});
        })
      );
    }),

    client.on('reactions.changed', ({postId, commentId, counts, total, recent}) => {
      const target: ReactionTarget =
        commentId === null ? {kind: 'post', id: postId} : {kind: 'comment', id: commentId};
      // The reader's own change is on its way: its answer brings the counts, and a post's faces.
      // Once it has, they're checked against these, and brought up to date if they differ.
      const isChangingHere = checkAfterLocalChange(localChangeKeys.reaction(target), () => {
        if (commentId === null) {
          const post = findCachedPost(postId);
          if (
            post &&
            !(hasCounts(post.reactions, counts, total) && hasFaces(post.reactions, recent))
          ) {
            refreshPost(postId);
          }
          return;
        }
        const comment = findCachedComment(queryClient, postId, commentId);
        if (comment && !hasCounts(comment.reactions, counts, total)) {
          invalidateSoon(listOf(comment), LIVE_REFETCH_SPREAD_MS.personal, true);
        }
      });
      if (isChangingHere) return;
      if (commentId === null) {
        void patchPost(postId, post => ({
          ...post,
          reactions: withCounts(post.reactions, counts, total, recent)
        }));
        return;
      }
      const comment = findCachedComment(queryClient, postId, commentId);
      if (!comment) return;
      void writeLive([listFilter(comment)], () =>
        patchComment(queryClient, comment, cached => ({
          ...cached,
          reactions: withCounts(cached.reactions, counts, total)
        }))
      );
    }),

    client.on('poll.changed', data => {
      void patchPost(data.postId, post =>
        post.poll ? {...post, poll: withVotes(post.poll, data)} : post
      );
    }),

    client.on('seen.changed', ({postId, seenCount}) => {
      const shown = findCachedPost(postId);
      // The event carries the count alone: it reaches everyone who can read the post, most of
      // whom may not see who. Readers who may (the author, the group's admins and moderators)
      // show the last people to see it, so for them the post is fetched again once the count is
      // in, spread as for an edit, once for a burst of views.
      const refreshFaces = shown?.viewer.canSeeSeenBy === true && shown.seenCount !== seenCount;
      void patchPost(postId, post =>
        post.seenCount === seenCount ? post : {...post, seenCount}
      ).then(() => {
        if (refreshFaces && !isStopped) refreshPost(postId);
      });
    }),

    client.on('membership.changed', ({groupId, role}) => {
      if (role === null) {
        // No longer a member: the group's posts go from the home feed and, unless it's open (or
        // it isn't known to be) or the reader is an owner or admin, who reads every group
        // (Peacock), from everywhere.
        const group =
          queryClient.getQueryData<Group>(groupKeys.detail(groupId)) ??
          queryClient
            .getQueryData<Page<GroupSummary>>(groupKeys.mine)
            ?.items.find(item => item.id === groupId);
        const reader = queryClient.getQueryData<SessionResponse>(sessionQueryKey)?.user;
        forgetGroupPosts(queryClient, groupId, {
          stillReadable: group?.privacy === 'open' || isAdminRole(reader?.orgRole)
        });
      }
      const spread = LIVE_REFETCH_SPREAD_MS.personal;
      invalidateSoon(groupKeys.all, spread);
      invalidateSoon(latestPostsQuery({kind: 'home'}).queryKey, spread);
    }),

    client.on('notification.created', () => {
      invalidateSoon(notificationKeys.all, LIVE_REFETCH_SPREAD_MS.personal);
    }),

    client.on('announcement.published', () => {
      const spread = LIVE_REFETCH_SPREAD_MS.content;
      invalidateAnnouncements(announcementKeys.pending(), spread);
      invalidateAnnouncements(announcementKeys.list(), spread);
    }),

    client.on('announcement.ended', () => {
      // It leaves the pending list, and its report stops changing.
      invalidateAnnouncements(announcementKeys.all, LIVE_REFETCH_SPREAD_MS.content);
    }),

    client.on('announcement.acknowledged', () => {
      // On the reader's other devices (and this one): it's no longer pending.
      invalidateAnnouncements(announcementKeys.pending(), LIVE_REFETCH_SPREAD_MS.personal);
    }),

    client.onResync(() => {
      // What was missed can't be replayed: everything that events keep up to date is refreshed.
      // Feeds on screen are refreshed in place, so they don't move; new posts show in the notice.
      const cache = queryClient.getQueryCache();
      for (const {queryKey} of cache.findAll({queryKey: ['feed'], type: 'active'})) {
        void refreshShownPosts(queryClient, queryKey, {
          write: apply => writeLive([{queryKey, exact: true}], apply)
        });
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
      invalidateAnnouncementsNow(announcementKeys.all);
    })
  ];

  return () => {
    isStopped = true;
    for (const stop of stops) stop();
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    checks.clear();
  };
}

/**
 * `summary` with these counts and, given a post's last reactors (`reactions.changed`'s `recent`),
 * those faces; anything else it holds stays, a post's faces too when the event has none (a
 * comment's, or an older server's).
 */
const withCounts = <S extends ReactionSummary>(
  summary: S,
  counts: ReactionCounts,
  total: number,
  recent?: UserSummary[] | null
): S => ({
  ...summary,
  counts: {...counts},
  total,
  ...(recent ? {recent: [...recent]} : {})
});

/** Whether `summary` has these counts. */
function hasCounts(summary: ReactionSummary, counts: ReactionCounts, total: number): boolean {
  return (
    summary.total === total && REACTION_TYPES.every(type => summary.counts[type] === counts[type])
  );
}

/**
 * Whether a post's `summary` shows these last reactors, the same people in the same order; true
 * when there are none to compare (an event from an older server).
 */
function hasFaces(
  summary: ReactionSummary & {recent?: UserSummary[]},
  recent: UserSummary[] | null | undefined
): boolean {
  if (!recent) return true;
  const shown = summary.recent ?? [];
  return shown.length === recent.length && shown.every((person, i) => person.id === recent[i]?.id);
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
 * Runs `change`, which turns the comment `commentId` into its tombstone, taking its menu and
 * buttons away. If focus was in it, the tombstone takes focus once the page has caught up, unless
 * focus has found somewhere else to be meanwhile.
 */
async function tombstoneKeepingFocus(commentId: string, change: () => Promise<void>) {
  const find = () => document.querySelector(`[data-comment-id="${CSS.escape(commentId)}"]`);
  const hadFocus = find()?.contains(document.activeElement) ?? false;
  await change();
  if (!hadFocus) return;
  // The cache tells React in a task of its own; the frame after it has the page changed.
  setTimeout(() =>
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) return;
      find()?.querySelector<HTMLElement>('[data-comment-tombstone]')?.focus();
    })
  );
}

/**
 * Runs `remove`, which takes `element` off the page. If focus was in it, focus moves to `next`
 * once the page has caught up, unless it has found somewhere else to be meanwhile: a post or
 * comment that someone else deleted doesn't leave a keyboard or screen reader user nowhere.
 */
async function removeKeepingFocus(
  element: Element | null | undefined,
  next: HTMLElement | null | undefined,
  remove: () => unknown
) {
  const hadFocus = element?.contains(document.activeElement) ?? false;
  await remove();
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
