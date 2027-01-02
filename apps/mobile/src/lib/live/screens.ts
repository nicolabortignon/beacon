// What each screen does with a live signal (signals.ts), without React: feeds, a post's screen and
// its comments. The hooks and screens run these against their own state. Pure, so it can be
// unit-tested in Node.

import type { Post } from '@beacon/core';
import type { ThreadState } from '../engagement/thread';
import type { FeedReader, FeedScope } from '../events';
import type { FeedAction } from '../feed';
import type { CommentChange, LiveCounts, LiveFeed, LiveSignal } from './signals';

/**
 * A feed's step for a signal: an action for its reducer; `check` (look for new posts, if the feed is
 * on screen); `resync` (look at everything again); or null when the signal isn't the feed's.
 */
export type FeedLiveStep = FeedAction | 'check' | 'resync' | null;

function isFeed(scope: FeedScope, feed: LiveFeed): boolean {
  if (scope.kind === 'group') return feed.kind === 'group' && feed.groupId === scope.groupId;
  return feed.kind === scope.kind;
}

/** `reader`: owners and admins keep a group's posts in hashtag feeds and Saved after leaving it. */
export function feedLiveStep(scope: FeedScope, signal: LiveSignal, reader: FeedReader = {}): FeedLiveStep {
  switch (signal.type) {
    case 'post-counts':
      return { type: 'post-live', postId: signal.postId, counts: signal.counts };
    case 'post-refreshed':
      return { type: 'post-refreshed', post: signal.post };
    case 'post-deleted':
      return { type: 'post-deleted', postId: signal.postId };
    case 'new-posts':
      return isFeed(scope, signal.feed) ? 'check' : null;
    case 'membership-changed':
      // The group's own screen reloads the group, and its posts once the reader's access changes.
      // Owners and admins still read it (Peacock): only Home, the groups they're in, drops its posts.
      if (signal.role === null) {
        if (scope.kind === 'group' || (reader.readsEveryGroup === true && scope.kind !== 'home')) return null;
        return { type: 'group-left', groupId: signal.groupId };
      }
      // Joined, or approved: the home feed now has the group's posts.
      return scope.kind === 'home' ? 'check' : null;
    case 'resync':
      return 'resync';
    case 'comments-changed':
    case 'comment-deleted':
    case 'comment-reactions':
      return null;
  }
}

/** What a post's screen does with a signal about its post. */
export type PostScreenLiveStep =
  | { readonly kind: 'counts'; readonly counts: LiveCounts }
  | { readonly kind: 'replace'; readonly post: Post }
  /** Someone else deleted it: the screen says so, rather than leaving under the reader. */
  | { readonly kind: 'deleted' }
  | { readonly kind: 'reload' }
  | null;

/** `groupId` is null until the post has loaded. */
export function postScreenLiveStep(postId: string, groupId: string | null, signal: LiveSignal): PostScreenLiveStep {
  switch (signal.type) {
    case 'post-counts':
      return signal.postId === postId ? { kind: 'counts', counts: signal.counts } : null;
    case 'post-refreshed':
      return signal.post.id === postId ? { kind: 'replace', post: signal.post } : null;
    case 'post-deleted':
      return signal.postId === postId ? { kind: 'deleted' } : null;
    case 'membership-changed':
      // No longer a member: the reader may no longer be able to read it.
      return signal.role === null && signal.groupId === groupId ? { kind: 'reload' } : null;
    case 'resync':
      return { kind: 'reload' };
    case 'new-posts':
    case 'comments-changed':
    case 'comment-deleted':
    case 'comment-reactions':
      return null;
  }
}

/** What an open thread looks at again for comments written or edited. */
export interface ThreadLookups {
  /** The newest page: new top-level comments, and threads' reply counts. */
  readonly newest: boolean;
  /** Top-level comments that were edited: the pages back to each are looked at. */
  readonly edited: readonly string[];
  /** Threads whose replies are loaded and changed. */
  readonly threads: readonly string[];
}

const NOTHING: ThreadLookups = { newest: false, edited: [], threads: [] };

export function threadLookups(state: ThreadState, changes: readonly CommentChange[]): ThreadLookups {
  if (!state.loaded) return NOTHING;
  let newest = false;
  const edited = new Set<string>();
  const threads = new Set<string>();
  const isListed = (id: string) => state.comments.some((comment) => comment.id === id);
  const threadOf = (id: string) =>
    Object.keys(state.replies).find((parentId) => {
      const replies = state.replies[parentId];
      return replies !== undefined && (replies.items.some((reply) => reply.id === id) || replies.added.some((reply) => reply.id === id));
    });
  // The reader's comment on its way from here: it joins the thread when it's sent.
  const isSending = (parentId: string | null) => state.pending.some((pending) => pending.draft.parentId === parentId);

  for (const { commentId, parentId, mine } of changes) {
    if (parentId === undefined) {
      if (isListed(commentId)) edited.add(commentId);
      const thread = threadOf(commentId);
      if (thread !== undefined) threads.add(thread);
      continue;
    }
    if (parentId === null) {
      if (!isListed(commentId) && !(mine && isSending(null))) newest = true;
      continue;
    }
    if (threadOf(commentId) !== undefined || (mine && isSending(parentId))) continue;
    // The thread's reply count is on its comment, in the newest page if it's recent.
    newest = true;
    if (state.replies[parentId]?.loaded === true) threads.add(parentId);
  }
  return { newest, edited: [...edited], threads: [...threads] };
}
