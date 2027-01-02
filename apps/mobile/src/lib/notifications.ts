// Notifications without React: the unread counts the tab badge shows, in one store the whole app
// shares; what a row says and where it leads; marking read ahead of the server's answer; and the
// list, a page at a time, with background checks that bring new notifications in on top. Pure, so it
// can be unit-tested in Node.

import {
  NOTIFICATION_LIMITS,
  notificationDestination,
  notificationSummary,
  type ListedNotification,
  type NotificationDestination,
  type Page,
  type UnreadCounts,
} from '@beacon/core';
import type { MediaRequest, PhotoSource } from './media/urls';
import { createListReducer, type ListAction, type ListState } from './pagedList';
import { formatTimeAgo, parseTime } from './time';

/** How often the unread counts are checked while the app is in the foreground. */
export const UNREAD_COUNTS_REFRESH_MS = 60_000;

// The unread counts

export interface NotificationsStore {
  /** The latest counts, or null before the first answer. The same object until they change. */
  readonly counts: () => UnreadCounts | null;
  /** Called whenever the counts change. Returns the unsubscribe function. */
  readonly subscribe: (listener: () => void) => () => void;
  /** Call before fetching the counts, and pass what it returns to `fetched`. */
  readonly beginFetch: () => number;
  /** A fetch's answer. Ignored if the counts changed here since it began: it would undo marking read. */
  readonly fetched: (token: number, counts: UnreadCounts) => void;
  /** Call before marking read, and pass what it returns to `setCounts` with that mark-read's counts. */
  readonly beginMutation: () => number;
  /**
   * The counts marking read answered with, or changed here ahead of that answer. Ignored when
   * `token` is from a mark-read that a newer one, or signing out, has overtaken.
   */
  readonly setCounts: (counts: UnreadCounts, token?: number) => void;
  /**
   * Notifications may have changed on the server: the counts are fetched again, and the list, if it's
   * open, checks for new ones. The realtime stream's `notification.created` event only needs this.
   */
  readonly invalidate: () => void;
  /** Called on `invalidate`. Returns the unsubscribe function. */
  readonly onInvalidate: (listener: () => void) => () => void;
  /** Signed out: the counts were someone else's. */
  readonly clear: () => void;
}

export function createNotificationsStore(): NotificationsStore {
  let current: UnreadCounts | null = null;
  // Bumped by every change made here, so a fetch that began before one can't undo it.
  let version = 0;
  // The latest mark-read: answers to older ones are out of date.
  let mutation = 0;
  const listeners = new Set<() => void>();
  const invalidations = new Set<() => void>();

  const write = (next: UnreadCounts | null) => {
    const same = next === null ? current === null : current !== null && current.notifications === next.notifications && current.chat === next.chat;
    if (same) return;
    current = next;
    // A listener that unsubscribes while handling a change doesn't skip the others.
    for (const listener of [...listeners]) listener();
  };

  return {
    counts: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    beginFetch: () => version,
    fetched: (token, counts) => {
      if (token === version) write(counts);
    },
    beginMutation: () => {
      mutation += 1;
      return mutation;
    },
    setCounts: (counts, token) => {
      if (token !== undefined && token !== mutation) return;
      version += 1;
      write(counts);
    },
    invalidate: () => {
      for (const listener of [...invalidations]) listener();
    },
    onInvalidate: (listener) => {
      invalidations.add(listener);
      return () => {
        invalidations.delete(listener);
      };
    },
    clear: () => {
      version += 1;
      mutation += 1;
      write(null);
    },
  };
}

/** The app's one store. */
export const notificationsStore: NotificationsStore = createNotificationsStore();

/** The counts once one more is read. 100 stands for "99+", so one fewer may still be 100 or more. */
export function countsAfterReadingOne(counts: UnreadCounts): UnreadCounts {
  if (counts.notifications >= NOTIFICATION_LIMITS.maxUnreadCount) return counts;
  return { ...counts, notifications: Math.max(0, counts.notifications - 1) };
}

export function countsAfterReadingAll(counts: UnreadCounts): UnreadCounts {
  return { ...counts, notifications: 0 };
}

// Marking read ahead of the server's answer

/** What's been marked read here, shown at once and kept over lists the server sent before it knew. */
export interface ReadMarks {
  /** When each was read, by ID. */
  readonly ids: Readonly<Record<string, string>>;
  /** "Mark all as read": every notification up to and including this one. */
  readonly upTo: { readonly id: string; readonly at: string } | null;
}

export const NO_READ_MARKS: ReadMarks = { ids: {}, upTo: null };

export function markRead(marks: ReadMarks, id: string, at: string): ReadMarks {
  return { ...marks, ids: { ...marks.ids, [id]: at } };
}

/** Marking it read failed: it's unread again. */
export function unmarkRead(marks: ReadMarks, id: string): ReadMarks {
  const { [id]: _unmarked, ...ids } = marks.ids;
  return { ...marks, ids };
}

/** Up to and including `upTo`, the newest shown, so any that arrived since stay unread. */
export function markAllRead(marks: ReadMarks, upTo: string, at: string): ReadMarks {
  // IDs are UUIDv7s, the same length in lowercase hex, so they sort in time order as text.
  if (marks.upTo !== null && marks.upTo.id >= upTo) return marks;
  return { ...marks, upTo: { id: upTo, at } };
}

function readAtHere(notification: ListedNotification, marks: ReadMarks): string | null {
  const one = marks.ids[notification.id];
  if (one !== undefined) return one;
  return marks.upTo !== null && notification.id <= marks.upTo.id ? marks.upTo.at : null;
}

/** The notifications as shown: those the server lists unread but were read here show as read. */
export function withReadMarks(items: readonly ListedNotification[], marks: ReadMarks): readonly ListedNotification[] {
  if (marks === NO_READ_MARKS) return items;
  return items.map((notification) => {
    if (notification.readAt !== null) return notification;
    const readAt = readAtHere(notification, marks);
    return readAt === null ? notification : { ...notification, readAt };
  });
}

/**
 * Whether "Mark all as read" has anything to do: a notification shown is unread, or unread ones are
 * further down than those loaded. Nothing shown means nothing to mark up to.
 */
export function hasUnread(items: readonly ListedNotification[], counts: UnreadCounts | null): boolean {
  if (items.length === 0) return false;
  return items.some((notification) => notification.readAt === null) || (counts?.notifications ?? 0) > 0;
}

// The list

export type NotificationListAction = ListAction<ListedNotification> | { readonly type: 'checked'; readonly page: Page<ListedNotification> };

const listReducer = createListReducer<ListedNotification>((notification) => notification.id);

/** Whether the first page is there: loaded once, whatever has happened since. */
export function isListLoaded(state: ListState<ListedNotification>): boolean {
  return state.request !== 'search' || state.status === 'done';
}

/**
 * The notifications loaded further down than a checked first page, kept under it: those older than
 * its oldest. None when the page is the whole list (no next page), or when it doesn't reach those
 * loaded: keeping them would leave a gap of notifications never shown, which "Mark all as read"
 * would mark read unseen.
 */
function keptUnderCheck(items: readonly ListedNotification[], page: Page<ListedNotification>): readonly ListedNotification[] {
  const oldest = page.items[page.items.length - 1];
  const newestLoaded = items[0];
  // IDs are UUIDv7s, the same length in lowercase hex, so they sort in time order as text.
  if (oldest === undefined || page.nextCursor === null || newestLoaded === undefined || newestLoaded.id < oldest.id) return [];
  return items.filter((notification) => notification.id < oldest.id);
}

/**
 * Pages as other lists do (pagedList.ts), plus `checked`: the first page fetched again in the
 * background. It stands for everything from its newest notification to its oldest, so new ones come
 * in on top, changed ones are updated and hidden ones (a deleted post, a group left) go; those
 * further down stay where they are, if the page reaches them (see keptUnderCheck).
 */
export function notificationListReducer(state: ListState<ListedNotification>, action: NotificationListAction): ListState<ListedNotification> {
  if (action.type !== 'checked') return listReducer(state, action);
  if (!isListLoaded(state) || (state.request === 'refresh' && state.status === 'loading')) return state;
  const { page } = action;
  const further = keptUnderCheck(state.items, page);
  // A failed refresh is over once a check gets through; a next page that failed still has to be tried again.
  const cleared = state.status === 'error' && state.request !== 'load-more' ? { status: 'done' as const, error: null } : {};
  return {
    ...state,
    ...cleared,
    items: [...page.items, ...further],
    // The next page follows the last one loaded, unless the check's page took their place.
    nextCursor: further.length > 0 ? state.nextCursor : page.nextCursor,
  };
}

// A row

/** What NotificationListItem shows for a notification. */
export interface NotificationRow {
  /** Empty for the moderation kinds, which name nobody: the avatar is the generic person. */
  readonly actorName: string;
  /** Gives the avatar the actor's own colour, as on the web and the rest of the app; none without an actor. */
  readonly actorId: string | undefined;
  readonly action: string;
  /** The group's name, in bold; empty when there's none to show. */
  readonly target: string;
  readonly excerpt: string | null;
  /** "5 minutes ago"; empty when the server sent no time it can read. */
  readonly time: string;
  readonly isUnread: boolean;
  /** What pressing does; undefined when it opens nothing (it's only marked read). */
  readonly accessibilityHint: string | undefined;
  /** The actor's photo, over their initials; null without one. */
  readonly actorPhoto: MediaRequest | null;
}

/** NotificationListItem's avatar, in points, for the variant of the actor's photo. */
const ACTOR_AVATAR_PT = 40;

/** `photoSource` loads the actor's photo (the app's `usePhotoSource`); without it, the row shows initials. */
export function notificationRow(notification: ListedNotification, now: number, photoSource?: PhotoSource): NotificationRow {
  const created = parseTime(notification.createdAt);
  return {
    ...notificationSummary(notification),
    actorId: notification.actor?.id,
    excerpt: notification.excerpt,
    time: created === null ? '' : formatTimeAgo(created, now),
    isUnread: notification.readAt === null,
    accessibilityHint: hintFor(notificationDestination(notification)),
    actorPhoto: notification.actor === null ? null : (photoSource?.(notification.actor.photo, ACTOR_AVATAR_PT) ?? null),
  };
}

/** What opening a notification does, for screen readers: nothing to say when it opens nothing. */
function hintFor(destination: NotificationDestination): string | undefined {
  if (destination.kind === 'none') return undefined;
  if (destination.kind === 'group') return 'Opens the group';
  return destination.commentId === null ? 'Opens the post' : 'Opens the comment';
}

/**
 * The post's screen, showing the comment (and the reply in its thread) a notification is about; or
 * the group's, for a notification about the group itself. `notificationRoute` answers null for a
 * notification that opens nothing (a moderation notification without a link).
 */
export type NotificationRoute =
  | {
      readonly pathname: '/posts/[id]';
      readonly params: { readonly id: string; readonly commentId?: string; readonly replyId?: string };
    }
  | { readonly pathname: '/groups/[id]'; readonly params: { readonly id: string } };

export function notificationRoute(notification: ListedNotification): NotificationRoute | null {
  const destination = notificationDestination(notification);
  if (destination.kind === 'none') return null;
  if (destination.kind === 'group') return { pathname: '/groups/[id]', params: { id: destination.groupId } };
  const { postId, commentId, replyId } = destination;
  const params: { id: string; commentId?: string; replyId?: string } = { id: postId };
  if (commentId !== null) params.commentId = commentId;
  if (replyId !== null) params.replyId = replyId;
  return { pathname: '/posts/[id]', params };
}
