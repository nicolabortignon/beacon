// Changes the person makes on one screen that other screens on the stack must show without a
// refetch: a new post appears at the top of the feed it was written from, an edit or pin shows
// everywhere the post is listed, a left group's posts leave the home feed. Pure, so it can be
// unit-tested in Node.

import type { Group, Post } from '@beacon/core';
import type { FeedAction } from './feed';

export type AppEvent =
  | { readonly type: 'post-created'; readonly post: Post }
  | { readonly type: 'post-updated'; readonly post: Post }
  | { readonly type: 'post-removed'; readonly postId: string }
  /** Joined, asked to join, cancelled a request, or the group's details changed. */
  | { readonly type: 'group-changed'; readonly group: Group }
  | { readonly type: 'group-left'; readonly groupId: string };

export interface EventBus {
  emit(event: AppEvent): void;
  /** Returns the unsubscribe function. */
  subscribe(listener: (event: AppEvent) => void): () => void;
}

export function createEventBus(): EventBus {
  const listeners = new Set<(event: AppEvent) => void>();
  return {
    emit(event) {
      // A listener that unsubscribes while handling an event doesn't skip the others.
      for (const listener of [...listeners]) listener(event);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The app's one bus. */
export const appEvents: EventBus = createEventBus();

/** Which posts a feed lists, so it only takes the changes that belong to it. */
export type FeedScope = { readonly kind: 'home' } | { readonly kind: 'group'; readonly groupId: string } | { readonly kind: 'hashtag'; readonly tag: string };

/**
 * The feed action for an event, or null when the event doesn't concern this feed. New posts go to
 * the home feed and to their group's feed. A hashtag feed can't tell which tags a new post has
 * without parsing it, so it finds new posts with its regular check instead.
 */
export function feedActionFor(scope: FeedScope, event: AppEvent): FeedAction | null {
  switch (event.type) {
    case 'post-created':
      if (scope.kind === 'home' || (scope.kind === 'group' && scope.groupId === event.post.group.id)) {
        return { type: 'post-created', post: event.post };
      }
      return null;
    case 'post-updated':
      return { type: 'post-updated', post: event.post };
    case 'post-removed':
      return { type: 'post-removed', postId: event.postId };
    case 'group-left':
      return scope.kind === 'home' ? { type: 'group-left', groupId: event.groupId } : null;
    case 'group-changed':
      return null;
  }
}
