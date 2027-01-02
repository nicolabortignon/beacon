import {
  type Post,
  type PostSetting,
  type PostSettings,
  postSettingsOf,
  withSetting
} from '@beacon/core';
import {MenuItem, Text} from '@react-spectrum/s2';
import BellIcon from '@react-spectrum/s2/icons/Bell';
import BookmarkIcon from '@react-spectrum/s2/icons/Bookmark';
import BookmarkSingleFilledIcon from '@react-spectrum/s2/icons/BookmarkSingleFilled';
import VolumeOffIcon from '@react-spectrum/s2/icons/VolumeOff';
import VolumeTwoIcon from '@react-spectrum/s2/icons/VolumeTwo';
import {type QueryClient, useQueryClient} from '@tanstack/react-query';
import {type Key, type ReactElement, useEffect, useRef} from 'react';
import {errorMessage} from '../lib/errors';
import {notificationKeys} from '../lib/notifications';
import {feedKey} from '../lib/posts';
import {postSettingsApi} from '../lib/postSettings';
import {sendAsMutation} from '../lib/sendAsMutation';
import {toast} from '../lib/toast';
import {announce} from '../ui/announce';
import {writeOverFetches} from './engagement/cacheWrites';
import {patchCachedPost, postFilters} from './engagement/postCache';

/** The menu's items for the reader's own settings, named by what pressing them does. */
export type PostSettingsAction = 'save' | 'unsave' | 'follow' | 'unfollow' | 'mute' | 'unmute';

interface ActionCopy {
  setting: PostSetting;
  on: boolean;
  label: string;
  /** Under the label, saying what it does. */
  description?: string;
  /** Said to screen readers once the server has it. */
  done: string;
  /** Starts the toast when it fails. */
  failed: string;
  Icon: typeof BellIcon;
}

export const POST_SETTINGS_ACTIONS: Readonly<Record<PostSettingsAction, ActionCopy>> = {
  save: {
    setting: 'saved',
    on: true,
    label: 'Save post',
    done: 'Post saved.',
    failed: 'The post wasn’t saved.',
    Icon: BookmarkIcon
  },
  unsave: {
    setting: 'saved',
    on: false,
    label: 'Remove from saved',
    done: 'Removed from saved.',
    failed: 'The post wasn’t removed from saved.',
    Icon: BookmarkSingleFilledIcon
  },
  follow: {
    setting: 'following',
    on: true,
    label: 'Follow post',
    description: 'Get notified about new comments',
    done: 'Following this post. You’ll be notified about new comments.',
    failed: 'The post wasn’t followed.',
    Icon: BellIcon
  },
  unfollow: {
    setting: 'following',
    on: false,
    label: 'Unfollow post',
    description: 'Stop notifications about new comments',
    done: 'Unfollowed. You’ll still be notified about replies and mentions.',
    failed: 'The post wasn’t unfollowed.',
    Icon: BellIcon
  },
  mute: {
    setting: 'muted',
    on: true,
    label: 'Mute post',
    description: 'No notifications about this post, even mentions',
    done: 'Post muted. You won’t be notified about it.',
    failed: 'The post wasn’t muted.',
    Icon: VolumeOffIcon
  },
  unmute: {
    setting: 'muted',
    on: false,
    label: 'Unmute post',
    description: 'Get notifications about it again',
    done: 'Post unmuted.',
    failed: 'The post wasn’t unmuted.',
    Icon: VolumeTwoIcon
  }
};

const KEYS: ReadonlySet<Key> = new Set(Object.keys(POST_SETTINGS_ACTIONS));

/**
 * The reader's settings items for a post, in menu order: save, follow, mute. While it's muted,
 * only "Unmute post" speaks for notifications: following would unmute it too, and two items doing
 * one thing would be confusing.
 */
export function postSettingsActions(settings: PostSettings): PostSettingsAction[] {
  const actions: PostSettingsAction[] = [settings.saved ? 'unsave' : 'save'];
  if (!settings.muted) actions.push(settings.following ? 'unfollow' : 'follow');
  actions.push(settings.muted ? 'unmute' : 'mute');
  return actions;
}

/**
 * The requests for one post's settings, one after another, so the server sees the reader's
 * changes in the order they made them.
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

/** Per query client, so each test (and each signed-in session) starts afresh. */
const chains = new WeakMap<QueryClient, Map<string, Chain>>();

function chainsOf(queryClient: QueryClient): Map<string, Chain> {
  let map = chains.get(queryClient);
  if (!map) {
    map = new Map();
    chains.set(queryClient, map);
  }
  return map;
}

/** Shows `settings` in every cached copy of the post: its own, the feeds and Saved. */
function show(queryClient: QueryClient, postId: string, settings: Partial<PostSettings>): void {
  void writeOverFetches(queryClient, postFilters(postId), () =>
    patchCachedPost(queryClient, postId, post => ({
      ...post,
      viewer: {...post.viewer, ...settings}
    }))
  );
}

function reason(error: unknown): string {
  return errorMessage(error, {
    saved_limit: 'You’ve saved 5,000 posts, the most Beacon keeps. Remove some from Saved first.',
    not_found: 'It may have been deleted.'
  });
}

/**
 * Makes one change to the reader's settings for `post`: shown at once everywhere the post is
 * cached, then sent. Quick changes go one after another; the last one's answer stays, and is
 * announced. If it fails, the settings go back to what the server last confirmed, and a toast
 * says why; when a change to another setting has followed it, only its own setting goes back, and
 * the toast still says why, as nothing else will. Saving or removing a post marks the Saved list
 * stale, so it's right when next opened but doesn't move while it's open. Muting or unmuting
 * refreshes the notifications and their badges: muting hides what the post told.
 */
export function changePostSetting(
  queryClient: QueryClient,
  post: Post,
  action: PostSettingsAction
): Promise<void> {
  const {setting, on, done, failed} = POST_SETTINGS_ACTIONS[action];
  const map = chainsOf(queryClient);
  const shown = postSettingsOf(post.viewer);
  let chain = map.get(post.id);
  if (!chain) {
    chain = {tail: Promise.resolve(), latest: 0, latestSetting: setting, confirmed: shown};
    map.set(post.id, chain);
  }
  const entry = chain;
  const attempt = ++entry.latest;
  entry.latestSetting = setting;
  show(queryClient, post.id, withSetting(shown, setting, on));
  entry.tail = entry.tail
    .then(() => sendAsMutation(queryClient, () => postSettingsApi.set(post.id, setting, on)))
    .then(
      answer => {
        const wasMuted = entry.confirmed.muted;
        entry.confirmed = answer;
        if (setting === 'saved') {
          void queryClient.invalidateQueries({
            queryKey: feedKey({kind: 'saved'}),
            refetchType: 'none'
          });
        }
        if (setting === 'muted' || answer.muted !== wasMuted) {
          void queryClient.invalidateQueries({queryKey: notificationKeys.all});
        }
        if (entry.latest !== attempt) return;
        map.delete(post.id);
        show(queryClient, post.id, answer);
        announce(done);
      },
      (error: unknown) => {
        if (entry.latest === attempt) {
          map.delete(post.id);
          show(queryClient, post.id, entry.confirmed);
        } else if (entry.latestSetting !== setting) {
          // The change that followed shows the rest, and its answer all three.
          show(queryClient, post.id, {[setting]: entry.confirmed[setting]});
        } else {
          // Undone or redone since: the person's latest choice speaks for it.
          return;
        }
        toast('negative', `${failed} ${reason(error)}`);
      }
    );
  return entry.tail;
}

export interface PostSettingsMenu {
  /** Items for the post's menu, for everyone who can read it. */
  items: ReactElement[];
  /** Handles the menu's action if it's one of these items; false otherwise. */
  onAction: (key: Key) => boolean;
}

/**
 * "Save post", "Follow post" and "Mute post" (or their opposites) for a post's overflow menu (see
 * PostCard.tsx). Every reader may set them, so every post has a menu. Each label says what
 * pressing it does, from the post's current state.
 */
export function usePostSettingsMenu(post: Post): PostSettingsMenu {
  const queryClient = useQueryClient();
  // The post as last shown, for an action chosen after a change already showed.
  const latest = useRef(post);
  useEffect(() => {
    latest.current = post;
  });
  return {
    items: postSettingsActions(post.viewer).map(action => {
      const {label, description, Icon} = POST_SETTINGS_ACTIONS[action];
      return (
        <MenuItem key={action} id={action} textValue={label}>
          <Icon />
          <Text slot="label">{label}</Text>
          {description && <Text slot="description">{description}</Text>}
        </MenuItem>
      );
    }),
    onAction: key => {
      if (!KEYS.has(key)) return false;
      void changePostSetting(queryClient, latest.current, key as PostSettingsAction);
      return true;
    }
  };
}
