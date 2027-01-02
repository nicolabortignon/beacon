// What each realtime event changes in the app (Alkaid), the mobile counterpart of the web app's
// routing (apps/web/src/live/routing.ts). Mobile has no shared cache: screens hold their own data
// and listen for signals (signals.ts), and the stores (notifications, announcements) are invalidated.
// Counts are set in place; anything else is fetched again, by the screens showing it. Pure apart from
// the injected client and API, so it can be unit-tested in Node.

import type { UserSummary } from '@beacon/core';
import type { RealtimeClient, ReactionCounts } from '@beacon/realtime';
import type { ApiClient } from '../api';
import { parseFaces } from '../engagementApi';
import { getPost, listMyGroups } from '../groupsApi';
import { notificationsStore } from '../notifications';
import { ownSettings as appOwnSettings, type OwnSettings } from '../postSettings';
import { localChanges as appLocalChanges, localChangeKeys, type LocalChanges } from './localChanges';
import { liveSignals, postHolders, withLiveCounts, type CommentChange, type LiveCounts, type LiveFeed, type LiveSignals, type PostHolders } from './signals';

/**
 * The longest the app waits before fetching for an event, in milliseconds. Each device waits a random
 * part of it, so the devices of everyone an event reached (a post in the company group reaches every
 * one) don't all ask at once; events that arrive meanwhile share the fetch. Events about the reader
 * alone need no spreading, only gathering. The same as the web app's.
 */
export const LIVE_REFETCH_SPREAD_MS = {
  /** Feeds looking for new posts: the notice can take a moment. */
  newPosts: 10_000,
  /** A post, open comments or announcements, for events about a whole group. */
  content: 5_000,
  /** Notifications, memberships and announcements, for the reader's own events. */
  personal: 200,
} as const;

/** `GET /groups?scope=mine` lists every group the reader is in, up to this many. */
const MY_GROUPS_LIMIT = 500;

/**
 * The pending announcements pinned on Home, for the announcement events: Antares's store fits
 * (`announcementsStore`, with `isAcknowledging` from its snapshot). Null while the app keeps none.
 */
export interface LiveAnnouncements {
  /** Fetches the pending list again. */
  invalidate(): void;
  /** Whether the reader is acknowledging one here: its banner stays, showing progress, until the server answers. */
  isAcknowledging(): boolean;
}

export interface LiveRoutingOptions {
  /** Fetches posts that changed while a screen holds them. */
  readonly api: ApiClient;
  /** The signed-in person: their own new posts are shown by this app already. */
  readonly readerId: string;
  readonly signals?: LiveSignals;
  readonly holders?: PostHolders;
  readonly changes?: LocalChanges;
  /** The reader's own settings for posts, as shown here (Alpheratz): fetched copies may be older. */
  readonly ownSettings?: Pick<OwnSettings, 'mark' | 'over'>;
  readonly notifications?: { invalidate(): void };
  readonly announcements?: LiveAnnouncements | null;
  /** Random numbers in [0, 1), for spreading fetches. `Math.random` by default. */
  readonly random?: () => number;
}

/**
 * Keeps the app in step with the realtime stream: counts are set wherever a post or comment is shown,
 * and screens are told what to fetch again (events carry IDs, not content). Nothing moves under the
 * reader: new posts wait behind the feed's "N new posts" notice, and new comments join the end of an
 * open thread. Counts the reader is changing here (a comment being sent or deleted, a reaction) are
 * left to the change and set from the last event once it has settled. After `resync`, everything on
 * screen is looked at again. Returns a function that stops routing.
 */
export function routeLiveEvents(client: RealtimeClient, options: LiveRoutingOptions): () => void {
  const { api, readerId } = options;
  const signals = options.signals ?? liveSignals;
  const holders = options.holders ?? postHolders;
  const changes = options.changes ?? appLocalChanges;
  const ownSettings = options.ownSettings ?? appOwnSettings;
  const notifications = options.notifications ?? notificationsStore;
  const announcements = options.announcements ?? null;
  const random = options.random ?? Math.random;

  let isStopped = false;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const afterLocal = new Map<string, () => void>();
  const commentChanges = new Map<string, CommentChange[]>();
  const requests = new Set<AbortController>();

  /** Runs `task` once after a random wait up to `spreadMs`, however often it's asked meanwhile. */
  function soon(key: string, spreadMs: number, task: () => void) {
    if (timers.has(key)) return;
    timers.set(
      key,
      setTimeout(
        () => {
          timers.delete(key);
          if (!isStopped) task();
        },
        Math.floor(random() * spreadMs),
      ),
    );
  }

  async function request<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    requests.add(controller);
    try {
      return await run(controller.signal);
    } finally {
      requests.delete(controller);
    }
  }

  /**
   * While the reader's own change to what `key` names is on its way from this device, keeps `apply`
   * (the latest event's) to run once it has settled, and says so. Events come in the order the server
   * made the changes, so the last one is the newest known; if the reader's change has an event still
   * to come, it follows and sets the counts again.
   */
  function afterLocalChange(key: string, apply: () => void): boolean {
    if (!changes.has(key)) return false;
    const isWaiting = afterLocal.has(key);
    afterLocal.set(key, apply);
    if (!isWaiting) {
      void changes.settled(key).then(() => {
        const run = afterLocal.get(key);
        afterLocal.delete(key);
        if (!isStopped) run?.();
      });
    }
    return true;
  }

  // Edited posts being fetched, by ID, with the counts that arrived meanwhile: the answer may be older.
  const postFetches = new Map<string, { readonly controller: AbortController; readonly counts: LiveCounts[] }>();

  function setCounts(postId: string, counts: LiveCounts) {
    postFetches.get(postId)?.counts.push(counts);
    signals.emit({ type: 'post-counts', postId, counts });
  }

  function setCommentCount(postId: string, commentCount: number) {
    const apply = () => setCounts(postId, { commentCount });
    if (!afterLocalChange(localChangeKeys.comments(postId), apply)) apply();
  }

  // The reader's groups, for telling whether a new post may be in their home feed: unknown until a
  // post first needs it, then kept up to date from their membership events. Without them (too many,
  // or the fetch failed, until the next resync), every new post may be in it.
  let myGroups: Set<string> | 'unknown' | 'loading' | 'too-many' | 'failed' = 'unknown';
  // Membership changes that arrive while the groups are loading: the listing may predate them.
  let membershipWhileLoading: { readonly groupId: string; readonly role: string | null }[] = [];

  function mayBeInHomeFeed(groupId: string): boolean {
    if (myGroups === 'unknown') {
      myGroups = 'loading';
      membershipWhileLoading = [];
      void request((signal) => listMyGroups(api, signal)).then((result) => {
        if (isStopped || myGroups !== 'loading') return;
        if (!result.ok) myGroups = 'failed';
        else if (result.data.items.length >= MY_GROUPS_LIMIT) myGroups = 'too-many';
        else {
          const mine = new Set(result.data.items.map((group) => group.id));
          for (const change of membershipWhileLoading) updateMyGroups(mine, change.groupId, change.role);
          myGroups = mine;
        }
        membershipWhileLoading = [];
      });
    }
    return typeof myGroups === 'string' || myGroups.has(groupId);
  }

  function updateMyGroups(mine: Set<string>, groupId: string, role: string | null) {
    if (role === null) mine.delete(groupId);
    else mine.add(groupId);
  }

  function lookForNewPosts(feed: LiveFeed) {
    const key = feed.kind === 'group' ? `new-posts:group:${feed.groupId}` : `new-posts:${feed.kind}`;
    soon(key, LIVE_REFETCH_SPREAD_MS.newPosts, () => signals.emit({ type: 'new-posts', feed }));
  }

  /**
   * A post that changed is fetched once, after a spread wait, if a screen holds it; they all take it,
   * with any counts that arrived while it was on its way, and the reader's own settings if they
   * changed them here meanwhile. A newer fetch of the same post calls off an older one, so an older
   * edit can't land last.
   */
  function refreshPost(postId: string) {
    if (!holders.isHeld(postId)) return;
    soon(`post:${postId}`, LIVE_REFETCH_SPREAD_MS.content, () => {
      // It may have gone from the screens during the wait.
      if (!holders.isHeld(postId)) return;
      postFetches.get(postId)?.controller.abort();
      const fetch = { controller: new AbortController(), counts: [] as LiveCounts[] };
      postFetches.set(postId, fetch);
      // The reader may be changing their settings for it meanwhile: those shown here stay.
      const settingsMark = ownSettings.mark(postId);
      void request((signal) => {
        signal.addEventListener('abort', () => fetch.controller.abort());
        return getPost(api, postId, fetch.controller.signal);
      }).then((result) => {
        if (postFetches.get(postId) === fetch) postFetches.delete(postId);
        // Gone or unreadable since: `post.deleted` (or the screen itself) takes it from here.
        if (isStopped || fetch.controller.signal.aborted || !result.ok) return;
        signals.emit({ type: 'post-refreshed', post: ownSettings.over(fetch.counts.reduce(withLiveCounts, result.data), settingsMark) });
      });
    });
  }

  /** Comments written or edited on a post: an open thread looks once for a burst, after a spread wait. */
  function commentsChanged(postId: string, change: CommentChange) {
    commentChanges.set(postId, [...(commentChanges.get(postId) ?? []), change]);
    soon(`comments:${postId}`, LIVE_REFETCH_SPREAD_MS.content, () => {
      const gathered = commentChanges.get(postId) ?? [];
      commentChanges.delete(postId);
      signals.emit({ type: 'comments-changed', postId, changes: gathered });
    });
  }

  /** `recent`, a post's last reactors, replaces its faces; undefined leaves them as they are. */
  function setReactions(postId: string, commentId: string | null, counts: ReactionCounts, total: number, recent: readonly UserSummary[] | undefined) {
    const apply = () => {
      if (commentId === null) setCounts(postId, { reactions: recent === undefined ? { counts, total } : { counts, total, recent } });
      else signals.emit({ type: 'comment-reactions', postId, commentId, counts, total });
    };
    const key = commentId === null ? localChangeKeys.reaction('post', postId) : localChangeKeys.reaction('comment', commentId);
    if (!afterLocalChange(key, apply)) apply();
  }

  /** Checks the pending announcements again, unless the reader is acknowledging one here. */
  function invalidateAnnouncements() {
    if (announcements !== null && !announcements.isAcknowledging()) announcements.invalidate();
  }

  const stops = [
    client.on('post.created', ({ groupId, authorId }) => {
      if (authorId === readerId) return;
      if (mayBeInHomeFeed(groupId)) lookForNewPosts({ kind: 'home' });
      lookForNewPosts({ kind: 'group', groupId });
      // Which hashtags a post has isn't in the event: every hashtag feed on screen looks.
      lookForNewPosts({ kind: 'hashtag' });
    }),

    client.on('post.updated', ({ postId }) => refreshPost(postId)),

    client.on('post.deleted', ({ postId }) => signals.emit({ type: 'post-deleted', postId })),

    client.on('comment.created', ({ commentId, postId, parentId, authorId, commentCount }) => {
      setCommentCount(postId, commentCount);
      commentsChanged(postId, { commentId, parentId, mine: authorId === readerId });
    }),

    client.on('comment.updated', ({ commentId, postId }) => commentsChanged(postId, { commentId, parentId: undefined, mine: false })),

    client.on('comment.deleted', ({ commentId, postId, commentCount, removedByModerator }) => {
      setCommentCount(postId, commentCount);
      // The reader's own deletion, here: it takes the comment away and counts it itself.
      if (changes.has(localChangeKeys.deletingComment(commentId))) return;
      // A moderator's removal leaves the comment's tombstone, with its replies (Eltanin).
      signals.emit({ type: 'comment-deleted', postId, commentId, removedByModerator: removedByModerator === true });
    }),

    client.on('reactions.changed', ({ postId, commentId, counts, total, recent }) =>
      // Events aren't checked on their way in: the faces are read as a post's are. A server from
      // before faces sends none, and a comment's are null: the faces shown stay as they are.
      setReactions(postId, commentId, counts, total, Array.isArray(recent) ? parseFaces(recent) : undefined),
    ),

    client.on('poll.changed', ({ postId, options: votes, voterCount, closedAt }) => setCounts(postId, { poll: { options: votes, voterCount, closedAt } })),

    client.on('seen.changed', ({ postId, seenCount }) => {
      setCounts(postId, { seenCount });
      // The faces beside "Seen by" aren't in the event, which reaches everyone who can read the post:
      // a screen showing them to a reader who may see who (the author, the group's admins and
      // moderators) fetches the post, spread and gathered as for an edit.
      if (holders.isHeldSeeingWho(postId)) refreshPost(postId);
    }),

    client.on('membership.changed', ({ groupId, role }) => {
      if (myGroups instanceof Set) updateMyGroups(myGroups, groupId, role);
      else if (myGroups === 'loading') membershipWhileLoading.push({ groupId, role });
      soon(`membership:${groupId}`, LIVE_REFETCH_SPREAD_MS.personal, () => signals.emit({ type: 'membership-changed', groupId, role }));
    }),

    client.on('notification.created', () => {
      soon('notifications', LIVE_REFETCH_SPREAD_MS.personal, () => notifications.invalidate());
    }),

    client.on('announcement.published', () => {
      if (announcements !== null) soon('announcements', LIVE_REFETCH_SPREAD_MS.content, invalidateAnnouncements);
    }),

    client.on('announcement.ended', () => {
      if (announcements !== null) soon('announcements', LIVE_REFETCH_SPREAD_MS.content, invalidateAnnouncements);
    }),

    client.on('announcement.acknowledged', () => {
      // On the reader's other devices (and this one): it's no longer pending.
      if (announcements !== null) soon('announcements:mine', LIVE_REFETCH_SPREAD_MS.personal, invalidateAnnouncements);
    }),

    client.onResync(() => {
      // What was missed can't be replayed: everything that events keep up to date is looked at again.
      myGroups = 'unknown';
      signals.emit({ type: 'resync' });
      notifications.invalidate();
      invalidateAnnouncements();
    }),
  ];

  return () => {
    isStopped = true;
    for (const stop of stops) stop();
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    afterLocal.clear();
    commentChanges.clear();
    for (const fetch of postFetches.values()) fetch.controller.abort();
    postFetches.clear();
    for (const controller of requests) controller.abort();
    requests.clear();
  };
}
