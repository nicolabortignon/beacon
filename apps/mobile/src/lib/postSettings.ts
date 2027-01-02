// Saving, following and muting posts (Alpheratz): the requests, the Saved list, and the words the
// post's action sheet uses. Each is the person's own, never shown to anyone else. Pure apart from
// the injected API client, so it runs in Node tests.

import { postSettingsOf, withSetting, type Post, type PostSetting, type PostSettings, type PostViewer, type SavedPostsPage } from '@beacon/core';
import { isRecord, type ApiClient, type ApiError, type ApiResult } from './api';
import { contractPath, type QueryParams } from './contract';
import type { AppEvent, PostPatch } from './events';
import { FEED_PAGE_SIZE, parsePost, type PageQuery } from './groupsApi';
import { notificationsStore } from './notifications';
import { nullableText, parseList } from './parsing';

/** The person's own actions in a post's action sheet, named by what pressing them does. */
export type PostSettingsAction = 'save' | 'unsave' | 'follow' | 'unfollow' | 'mute' | 'unmute';

export interface PostSettingsCopy {
  readonly setting: PostSetting;
  readonly on: boolean;
  readonly label: string;
  /** The accessibility hint: what it does. */
  readonly hint: string;
  /** Confirmed once the server has it (a toast). */
  readonly done: string;
  /** What didn't happen, starting the failure's toast (as on the web). */
  readonly failed: string;
}

export const POST_SETTINGS_COPY: Readonly<Record<PostSettingsAction, PostSettingsCopy>> = {
  save: { setting: 'saved', on: true, label: 'Save post', hint: 'Keeps it in Saved, on the Me tab', done: 'Post saved.', failed: 'The post wasn’t saved' },
  unsave: {
    setting: 'saved',
    on: false,
    label: 'Remove from saved',
    hint: 'Takes it out of Saved',
    done: 'Removed from saved.',
    failed: 'The post wasn’t removed from saved',
  },
  follow: {
    setting: 'following',
    on: true,
    label: 'Follow post',
    hint: 'Get notified about new comments',
    done: 'Following this post. You’ll be notified about new comments.',
    failed: 'The post wasn’t followed',
  },
  unfollow: {
    setting: 'following',
    on: false,
    label: 'Unfollow post',
    hint: 'Stop notifications about new comments',
    done: 'Unfollowed. You’ll still be notified about replies and mentions.',
    failed: 'The post wasn’t unfollowed',
  },
  mute: {
    setting: 'muted',
    on: true,
    label: 'Mute post',
    hint: 'No notifications about this post, even mentions',
    done: 'Post muted. You won’t be notified about it.',
    failed: 'The post wasn’t muted',
  },
  unmute: {
    setting: 'muted',
    on: false,
    label: 'Unmute post',
    hint: 'Get notifications about it again',
    done: 'Post unmuted.',
    failed: 'The post wasn’t unmuted',
  },
};

/** Only settings that are exactly `true` count. */
export function parsePostSettings(data: unknown): PostSettings | undefined {
  if (!isRecord(data)) return undefined;
  return { saved: data.saved === true, following: data.following === true, muted: data.muted === true };
}

/**
 * `PUT` (on) or `DELETE` (off) `/posts/{id}/save|follow|mute`: all three settings as they are
 * afterwards, which can differ from a guess (following a muted post unmutes it; unmuting follows
 * again what the person wrote or commented on).
 */
export function setPostSetting(api: ApiClient, postId: string, setting: PostSetting, on: boolean): Promise<ApiResult<PostSettings>> {
  const method = on ? 'PUT' : 'DELETE';
  const options = { parse: parsePostSettings };
  switch (setting) {
    case 'saved':
      return api.request(method, contractPath('/posts/{id}/save', { id: postId }), options);
    case 'following':
      return api.request(method, contractPath('/posts/{id}/follow', { id: postId }), options);
    case 'muted':
      return api.request(method, contractPath('/posts/{id}/mute', { id: postId }), options);
  }
}

/** `GET /me/saved-posts`: the person's saved posts, most recently saved first. */
export function listSavedPosts(api: ApiClient, query: PageQuery, signal?: AbortSignal): Promise<ApiResult<SavedPostsPage>> {
  const params: QueryParams<'/me/saved-posts', 'get'> = { cursor: query.cursor ?? undefined, limit: query.limit ?? FEED_PAGE_SIZE };
  return api.request('GET', contractPath('/me/saved-posts'), {
    query: params,
    signal,
    parse: (data) => {
      if (!isRecord(data)) return undefined;
      const items = parseList(data.items, parsePost);
      const nextCursor = nullableText(data.nextCursor);
      return items === undefined || nextCursor === undefined ? undefined : { items, nextCursor };
    },
  });
}

/** The patch that shows `settings`: each screen sets them in its own copy's viewer flags. */
export function settingsPatch(settings: Partial<PostSettings>): PostPatch {
  return { settings };
}

/** What a post's header says of the person's own settings, for them only: "Muted", or nothing. */
export interface PostSettingsMarker {
  readonly icon: 'muted';
  readonly text: string;
  /** What screen readers hear: why the post's comments and mentions don't reach them, and where to undo it. */
  readonly spoken: string;
}

export function postSettingsMarker(viewer: Pick<PostViewer, 'muted'>): PostSettingsMarker | null {
  if (!viewer.muted) return null;
  return { icon: 'muted', text: 'Muted', spoken: 'Muted: you won’t be notified about this post. Unmute it from More actions.' };
}

/** Taken before fetching a copy of a post, for `OwnSettings.over` once it arrives. */
export interface OwnSettingsMark {
  readonly changes: number;
  readonly changing: boolean;
}

/**
 * The person's settings as shown here, for each post they've changed them on. A copy of the post
 * fetched while a change was on its way, or made since (the live updates' refresh of an edited
 * post), may have older settings: it takes these instead. Nobody else can change them, so the
 * copy's other fields are still the newer ones.
 */
export interface OwnSettings {
  /** A change to the post's settings is on its way. Call what it returns once it's answered. */
  begin(postId: string): () => void;
  /** The settings now shown for the post. */
  shown(postId: string, settings: Partial<PostSettings>): void;
  mark(postId: string): OwnSettingsMark;
  /** `post`, fetched since `mark`, with the settings shown here if they may be newer. */
  over(post: Post, mark: OwnSettingsMark): Post;
}

export function createOwnSettings(): OwnSettings {
  const posts = new Map<string, { changes: number; pending: number; settings: Partial<PostSettings> }>();
  const entry = (postId: string) => {
    let found = posts.get(postId);
    if (found === undefined) {
      found = { changes: 0, pending: 0, settings: {} };
      posts.set(postId, found);
    }
    return found;
  };
  return {
    begin(postId) {
      const changed = entry(postId);
      changed.changes += 1;
      changed.pending += 1;
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        changed.pending -= 1;
      };
    },
    shown(postId, settings) {
      const changed = entry(postId);
      changed.settings = { ...changed.settings, ...settings };
    },
    mark(postId) {
      const changed = posts.get(postId);
      return { changes: changed?.changes ?? 0, changing: (changed?.pending ?? 0) > 0 };
    },
    over(post, mark) {
      const changed = posts.get(post.id);
      if (changed === undefined || (!mark.changing && changed.pending === 0 && changed.changes === mark.changes)) return post;
      return { ...post, viewer: { ...post.viewer, ...changed.settings } };
    },
  };
}

/** The app's one registry. */
export const ownSettings: OwnSettings = createOwnSettings();

/**
 * The requests for one post's settings, one after another, so the server sees the person's changes
 * in the order they made them.
 */
interface Chain {
  tail: Promise<void>;
  /** The number of the last change made; only its answer is shown. */
  latest: number;
  /** The setting the last change made is to. */
  latestSetting: PostSetting;
  /** What the server last confirmed (or what was shown before the first change). */
  confirmed: PostSettings;
}

const chains = new Map<string, Chain>();

export interface PostSettingsDeps {
  readonly api: ApiClient;
  /** The app's event bus: every screen listing the post takes the patch. */
  readonly emit: (event: AppEvent) => void;
  /** Says it's done (a toast, which screen readers hear too). */
  readonly announce: (message: string) => void;
  /** Explains a failure (a toast). */
  readonly fail: (title: string, error: ApiError) => void;
  /** The notifications and their badges (the app's store by default). */
  readonly notifications?: { invalidate(): void };
  /** Where what's shown is kept for copies fetched meanwhile (the app's registry by default). */
  readonly own?: OwnSettings;
}

/**
 * Makes one change to the person's settings for `post`: shown at once on every screen listing it,
 * then sent. Quick changes go one after another; the last one's answer stays, and is confirmed. If
 * it fails, the settings go back to what the server last confirmed, and `fail` explains; when a
 * change to another setting has followed it, only its own setting goes back, and `fail` still
 * explains, as nothing else will. Muting or unmuting refreshes the notifications and their
 * badges, once the server has it: muting hides what the post told.
 */
export function changePostSetting(deps: PostSettingsDeps, post: Post, action: PostSettingsAction): Promise<void> {
  const { setting, on, done, failed } = POST_SETTINGS_COPY[action];
  const notifications = deps.notifications ?? notificationsStore;
  const own = deps.own ?? ownSettings;
  const shown = postSettingsOf(post.viewer);
  let chain = chains.get(post.id);
  if (chain === undefined) {
    chain = { tail: Promise.resolve(), latest: 0, latestSetting: setting, confirmed: shown };
    chains.set(post.id, chain);
  }
  const entry = chain;
  const attempt = ++entry.latest;
  entry.latestSetting = setting;
  const show = (settings: Partial<PostSettings>) => {
    own.shown(post.id, settings);
    deps.emit({ type: 'post-patched', postId: post.id, patch: settingsPatch(settings) });
  };
  const settled = own.begin(post.id);
  show(withSetting(shown, setting, on));
  entry.tail = entry.tail.then(async () => {
    try {
      const result = await setPostSetting(deps.api, post.id, setting, on);
      if (result.ok) {
        const wasMuted = entry.confirmed.muted;
        entry.confirmed = result.data;
        if (setting === 'muted' || result.data.muted !== wasMuted) notifications.invalidate();
      }
      if (entry.latest === attempt) {
        chains.delete(post.id);
        if (result.ok) {
          show(result.data);
          deps.announce(done);
        } else {
          show(entry.confirmed);
          deps.fail(failed, result.error);
        }
      } else if (!result.ok && entry.latestSetting !== setting) {
        // The change that followed shows the rest, and its answer all three.
        show({ [setting]: entry.confirmed[setting] });
        deps.fail(failed, result.error);
      }
    } finally {
      settled();
    }
  });
  return entry.tail;
}
