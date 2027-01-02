// What the realtime stream's events mean for the screens, as the live routing (routing.ts) tells
// them: counts to set in place, a post to put back where it is, a post or comment that's gone, new
// posts or comments to look for, a membership that changed, and `resync`. Screens hold their own data
// (there's no shared cache on mobile), so each listens here and changes its own copy, as they do for
// the reader's own changes on the app's event bus (events.ts). Pure, so it can be unit-tested in Node.

import type { Post, ReactionSummary, UserSummary } from '@beacon/core';
import type { GroupRole, PollChangedData, ReactionCounts } from '@beacon/realtime';

/** Counts an event carries for a post: each is the server's, as it is now. */
export interface LiveCounts {
  readonly commentCount?: number;
  readonly seenCount?: number;
  /**
   * Everyone's reactions; the reader's own choice isn't in them, and stays as it is. `recent`, the
   * post's last reactors, replaces its faces; without it, they stay as they are.
   */
  readonly reactions?: { readonly counts: ReactionCounts; readonly total: number; readonly recent?: readonly UserSummary[] };
  /** Each option's votes, the voters and when it closed; the reader's own votes stay as they are. */
  readonly poll?: Pick<PollChangedData, 'options' | 'voterCount' | 'closedAt'>;
}

/** The feeds a new post may be in: the home feed, its group's, and (the event doesn't say which) every hashtag's. */
export type LiveFeed = { readonly kind: 'home' } | { readonly kind: 'group'; readonly groupId: string } | { readonly kind: 'hashtag' };

/** A comment that was written or edited. */
export interface CommentChange {
  readonly commentId: string;
  /** The thread's top-level comment for a reply, null for a top-level comment, undefined when not known (an edit). */
  readonly parentId: string | null | undefined;
  /** Written by the reader (on another device, or on its way from this one). */
  readonly mine: boolean;
}

export type LiveSignal =
  /** Counts for a post changed: every copy of it takes them. */
  | { readonly type: 'post-counts'; readonly postId: string; readonly counts: LiveCounts }
  /** A post was edited, pinned or unpinned: copies are replaced where they are, nothing moves. */
  | { readonly type: 'post-refreshed'; readonly post: Post }
  /** Someone deleted a post. */
  | { readonly type: 'post-deleted'; readonly postId: string }
  /** Someone else wrote posts that this feed may list: on screen, it looks for them. */
  | { readonly type: 'new-posts'; readonly feed: LiveFeed }
  /** The post's comments were written or edited: an open thread looks again where they are. */
  | { readonly type: 'comments-changed'; readonly postId: string; readonly changes: readonly CommentChange[] }
  /**
   * Someone deleted a comment (a top-level one takes its replies), or a moderator removed it
   * (`removedByModerator`): then it stays as its tombstone, with its replies.
   */
  | { readonly type: 'comment-deleted'; readonly postId: string; readonly commentId: string; readonly removedByModerator: boolean }
  /** A comment's reactions changed. */
  | { readonly type: 'comment-reactions'; readonly postId: string; readonly commentId: string; readonly counts: ReactionCounts; readonly total: number }
  /** The reader's membership of a group changed: `role` is theirs now, null when they aren't a member. */
  | { readonly type: 'membership-changed'; readonly groupId: string; readonly role: GroupRole | null }
  /** What was missed can't be replayed: everything on screen is looked at again. */
  | { readonly type: 'resync' };

export interface LiveSignals {
  emit(signal: LiveSignal): void;
  /** Returns the unsubscribe function. */
  subscribe(listener: (signal: LiveSignal) => void): () => void;
}

export function createLiveSignals(): LiveSignals {
  const listeners = new Set<(signal: LiveSignal) => void>();
  return {
    emit(signal) {
      // A listener that unsubscribes while handling a signal doesn't skip the others.
      for (const listener of [...listeners]) listener(signal);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The app's one channel. */
export const liveSignals: LiveSignals = createLiveSignals();

/** What a screen holds of a post, for the routing: its viewer flags say what the reader may see. */
export type HeldPost = Pick<Post, 'viewer'>;

/**
 * Which posts the screens hold: an edited post is fetched only when one does, and then once for all
 * of them. Feeds and post screens each register what they hold while they're mounted.
 */
export interface PostHolders {
  /** `find` gives this screen's copy of the post, or undefined when it hasn't got it. Returns the function that lets go. */
  hold(find: (postId: string) => HeldPost | undefined): () => void;
  isHeld(postId: string): boolean;
  /**
   * Whether a screen holds the post for a reader who may see who has seen it (`viewer.canSeeSeenBy`):
   * the faces beside its "Seen by" come only with the post.
   */
  isHeldSeeingWho(postId: string): boolean;
}

export function createPostHolders(): PostHolders {
  const holders = new Set<(postId: string) => HeldPost | undefined>();
  const copies = (postId: string) => [...holders].flatMap((find) => find(postId) ?? []);
  return {
    hold(find) {
      // Wrapped, so the same function registered twice is let go of once each.
      const entry = (postId: string) => find(postId);
      holders.add(entry);
      return () => {
        holders.delete(entry);
      };
    },
    isHeld: (postId) => [...holders].some((find) => find(postId) !== undefined),
    isHeldSeeingWho: (postId) => copies(postId).some((post) => post.viewer.canSeeSeenBy),
  };
}

/** The app's one registry. */
export const postHolders: PostHolders = createPostHolders();

const sameCounts = (summary: ReactionSummary, counts: ReactionCounts, total: number) =>
  summary.total === total && (Object.keys(counts) as (keyof ReactionCounts)[]).every((type) => summary.counts[type] === counts[type]);

/** The same faces, as they're drawn: the same people in the same order, with the same names and photos. */
const sameFaces = (shown: readonly UserSummary[] | undefined, next: readonly UserSummary[]) =>
  shown !== undefined &&
  shown.length === next.length &&
  shown.every((person, index) => {
    const other = next[index];
    return other !== undefined && person.id === other.id && person.displayName === other.displayName && person.photo?.thumb === other.photo?.thumb;
  });

/** The post with the counts an event carries; the same post when they're what it has already. */
export function withLiveCounts(post: Post, counts: LiveCounts): Post {
  let next = post;
  if (counts.commentCount !== undefined && counts.commentCount !== next.commentCount) next = { ...next, commentCount: counts.commentCount };
  if (counts.seenCount !== undefined && counts.seenCount !== next.seenCount) next = { ...next, seenCount: counts.seenCount };
  const { reactions, poll } = counts;
  if (reactions !== undefined) {
    // A post kept from before faces has no `recent`.
    const recent = reactions.recent !== undefined && !sameFaces(next.reactions.recent, reactions.recent) ? [...reactions.recent] : undefined;
    if (recent !== undefined || !sameCounts(next.reactions, reactions.counts, reactions.total)) {
      next = { ...next, reactions: { ...next.reactions, counts: { ...reactions.counts }, total: reactions.total, ...(recent === undefined ? {} : { recent }) } };
    }
  }
  if (poll !== undefined && next.poll !== null) {
    const votes = new Map(poll.options.map((option) => [option.id, option.voteCount]));
    const current = next.poll;
    const changed =
      current.voterCount !== poll.voterCount ||
      current.closedAt !== poll.closedAt ||
      current.options.some((option) => (votes.get(option.id) ?? option.voteCount) !== option.voteCount);
    if (changed) {
      next = {
        ...next,
        poll: {
          ...current,
          options: current.options.map((option) => ({ ...option, voteCount: votes.get(option.id) ?? option.voteCount })),
          voterCount: poll.voterCount,
          closedAt: poll.closedAt,
        },
      };
    }
  }
  return next;
}
