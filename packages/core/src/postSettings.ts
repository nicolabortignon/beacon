/**
 * Saving, following and muting posts (Alpheratz): each person's own settings for a post, never
 * shown to anyone else. Mirrors docs/plans/2027-01-01-alpheratz-save-follow.md;
 * postSettings.contract.ts checks these against the server's OpenAPI contract (@beacon/api).
 *
 * The same three fields are on every post, in `post.viewer`, so menus know the state without
 * asking.
 */

import type { Page } from './accounts';
import type { Post } from './groups';

/**
 * The reader's own settings for a post, as `PUT`/`DELETE /posts/{id}/save|follow|mute` answer
 * them: all three, as they are after the change.
 */
export interface PostSettings {
  /** In the reader's Saved list. */
  saved: boolean;
  /** Told about new comments. Never true while muted. */
  following: boolean;
  /** Told nothing about the post, even mentions. */
  muted: boolean;
}

/** `GET /me/saved-posts`: most recently saved first. */
export type SavedPostsPage = Page<Post>;

/** What the server enforces. */
export const POST_SETTINGS_LIMITS = {
  /** Most posts one person can have saved (`409 saved_limit`). */
  maxSaved: 5000,
  /** Changes a minute per person, shared with reactions, votes and acknowledgements. */
  changesPerMinute: 120,
} as const;

/** One of the three settings, as the menus and their requests name them. */
export type PostSetting = keyof PostSettings;

/**
 * What the reader's settings become after turning `setting` on or off, as the server decides it:
 * following a muted post unmutes it, muting unfollows, and unfollowing a muted post leaves it
 * muted. For optimistic updates; the server's answer then replaces the guess. Unmuting can't be
 * guessed exactly (the server follows again if they wrote the post or commented on it), so it
 * leaves `following` as it was.
 */
export function withSetting(settings: PostSettings, setting: PostSetting, on: boolean): PostSettings {
  switch (setting) {
    case 'saved':
      return { ...settings, saved: on };
    case 'following':
      if (on) return { ...settings, following: true, muted: false };
      return { ...settings, following: false };
    case 'muted':
      if (on) return { ...settings, following: false, muted: true };
      return { ...settings, muted: false };
  }
}

/** The settings part of a post's viewer fields. */
export function postSettingsOf(viewer: PostSettings): PostSettings {
  return { saved: viewer.saved, following: viewer.following, muted: viewer.muted };
}
