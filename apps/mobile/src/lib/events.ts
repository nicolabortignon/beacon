// Changes the person makes on one screen that other screens on the stack must show without a
// refetch: a new post appears at the top of the feed it was written from, an edit or pin shows
// everywhere the post is listed, a left group's posts leave the home and hashtag feeds. Pure, so
// it can be unit-tested in Node.

import type { Group, Post, PostSettings } from '@beacon/core';
import type { FeedAction } from './feed';

/**
 * Part of a post changed here, its engagement or the person's own settings: each screen changes
 * only these fields in its own copy. The settings go into the copy's own `viewer`, whose other
 * flags (what the person may do) stay as that copy has them.
 */
export type PostPatch = Partial<Pick<Post, 'reactions' | 'commentCount' | 'poll'>> & { readonly settings?: Partial<PostSettings> };

export function patchPost(post: Post, patch: PostPatch): Post {
  const { settings, ...rest } = patch;
  const patched = { ...post, ...rest };
  return settings === undefined ? patched : { ...patched, viewer: { ...post.viewer, ...settings } };
}

export type AppEvent =
  | { readonly type: 'post-created'; readonly post: Post }
  | { readonly type: 'post-updated'; readonly post: Post }
  /** Only part of the post's engagement changed, so screens keep the rest of their copy, which may be fresher. */
  | { readonly type: 'post-patched'; readonly postId: string; readonly patch: PostPatch }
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

/** Which posts a feed lists, so it only takes the changes that belong to it. Saved lists the person's saved posts. */
export type FeedScope =
  | { readonly kind: 'home' }
  | { readonly kind: 'group'; readonly groupId: string }
  | { readonly kind: 'hashtag'; readonly tag: string }
  | { readonly kind: 'saved' };

/** Who is reading a feed, as far as what they may still read after leaving a group goes. */
export interface FeedReader {
  /**
   * The organisation's owners and admins read every group without joining (Peacock, `readsEveryGroup`
   * in groups.ts): a group they leave keeps its posts in hashtag feeds and Saved.
   */
  readonly readsEveryGroup?: boolean;
}

/**
 * The feed action for an event, or null when the event doesn't concern this feed. New posts go to
 * the home feed and to their group's feed. A hashtag feed can't tell which tags a new post has
 * without parsing it, so it finds new posts with its regular check instead.
 */
export function feedActionFor(scope: FeedScope, event: AppEvent, reader: FeedReader = {}): FeedAction | null {
  switch (event.type) {
    case 'post-created':
      if (scope.kind === 'home' || (scope.kind === 'group' && scope.groupId === event.post.group.id)) {
        return { type: 'post-created', post: event.post };
      }
      return null;
    case 'post-updated':
      return { type: 'post-updated', post: event.post };
    case 'post-patched':
      return { type: 'post-patched', postId: event.postId, patch: event.patch };
    case 'post-removed':
      return { type: 'post-removed', postId: event.postId };
    case 'group-left':
      // The group's own screen reloads its feed once the person's role there has changed. Saved
      // drops the group's posts too: a closed group's can no longer be read, and an open group's
      // come back when Saved is next loaded. Owners and admins still read them, so only Home, which
      // lists the groups they're in, drops them.
      if (scope.kind === 'group' || (reader.readsEveryGroup === true && scope.kind !== 'home')) return null;
      return { type: 'group-left', groupId: event.groupId };
    case 'group-changed':
      return null;
  }
}

export type PostScreenAction =
  | { readonly kind: 'replace'; readonly post: Post }
  | { readonly kind: 'patch'; readonly patch: PostPatch }
  | { readonly kind: 'deleted' }
  | { readonly kind: 'reload' };

/**
 * What a screen showing one post does with an event: show the edit, say it was deleted, or load it
 * again. `groupId` is null until the post has loaded.
 */
export function postScreenActionFor(postId: string, groupId: string | null, event: AppEvent): PostScreenAction | null {
  switch (event.type) {
    case 'post-updated':
      return event.post.id === postId ? { kind: 'replace', post: event.post } : null;
    case 'post-patched':
      return event.postId === postId ? { kind: 'patch', patch: event.patch } : null;
    case 'post-removed':
      return event.postId === postId ? { kind: 'deleted' } : null;
    case 'group-left':
      // The person may no longer be able to read it.
      return event.groupId === groupId ? { kind: 'reload' } : null;
    case 'post-created':
    case 'group-changed':
      return null;
  }
}
