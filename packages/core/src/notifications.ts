/**
 * Beacon notifications (Alnilam): mentions in posts and comments, comments on your posts and on
 * posts you follow, replies to your comments and closed polls, with unread counts and marking read.
 *
 * Mirrors the contract in docs/plans/2027-01-01-alnilam-notifications.md, with following and
 * muting from docs/plans/2027-01-01-alpheratz-save-follow.md.
 * notifications.contract.ts checks that these are exactly the types generated from the server's
 * OpenAPI contract (@beacon/api). All timestamps are RFC 3339 strings; all IDs are UUIDv7
 * strings, in time order.
 */

import type { Page, UserSummary } from './accounts';
import type { GroupRef } from './groups';

/** What a notification is about. */
export type NotificationKind =
  | 'post_mention'
  | 'comment_mention'
  | 'post_comment'
  | 'comment_reply'
  | 'poll_closed'
  // Alpheratz: a comment on a post the recipient follows (at most one unread per post).
  | 'followed_post_comment'
  // Fomalhaut: an owner or admin made the recipient an admin of a group. About the group: no post.
  | 'group_admin_appointed'
  // Gacrux: the recipient was added to a group the organisation requires of them, by whoever
  // required it. About the group: no post.
  | 'required_group_added';

/** Every kind. `NOTIFICATION_ACTIONS` words each one. */
export const NOTIFICATION_KINDS: readonly NotificationKind[] = [
  'post_mention',
  'comment_mention',
  'post_comment',
  'comment_reply',
  'poll_closed',
  'followed_post_comment',
  'group_admin_appointed',
  'required_group_added',
];

/**
 * What each kind says between the actor's name and the group's: "Ana mentioned you in Marketing".
 * The web and mobile apps word notifications the same way. A closed poll's actor is whoever closed
 * it, or its author when it closed by itself at the time they set.
 */
export const NOTIFICATION_ACTIONS: Readonly<Record<NotificationKind, string>> = {
  post_mention: 'mentioned you in',
  comment_mention: 'mentioned you in a comment in',
  post_comment: 'commented on your post in',
  comment_reply: 'replied to your comment in',
  poll_closed: 'closed a poll you voted in, in',
  followed_post_comment: 'commented on a post you follow in',
  group_admin_appointed: 'made you an admin of',
  required_group_added: 'added you to the required group',
};

/**
 * What a kind the app doesn't know says (from a newer server than the app, such as an old phone
 * build that can't be made to update): "**Ana** was active in **Marketing**". It opens the post.
 * Showing it, rather than leaving it out, keeps the unread badge and "Mark all as read" right.
 */
export const NOTIFICATION_FALLBACK_ACTION = 'was active in';

const KNOWN_KINDS: ReadonlySet<unknown> = new Set(NOTIFICATION_KINDS);

/** Whether the app knows this kind, and has words for it. */
export function isNotificationKind(value: unknown): value is NotificationKind {
  return KNOWN_KINDS.has(value);
}

/**
 * A notification as the apps list it. A kind the app doesn't know reads as `'unknown'`, with the
 * server's name for it in `rawKind`, and is still listed, counted and marked read.
 */
export interface ListedNotification extends Omit<Notification, 'kind'> {
  kind: NotificationKind | 'unknown';
  /** The server's name for a kind the app doesn't know. */
  rawKind?: string;
}

/**
 * A notification's sentence in the parts the list rows take, the names in bold around the action:
 * "**Ana** mentioned you in **Marketing**".
 */
export interface NotificationSummary {
  actorName: string;
  action: string;
  /** The group's name. */
  target: string;
}

/** A kind the app doesn't know gets `NOTIFICATION_FALLBACK_ACTION`, even passed through unparsed. */
export function notificationSummary(
  notification: Pick<ListedNotification, 'kind' | 'actor' | 'group'>,
): NotificationSummary {
  const { kind } = notification;
  return {
    actorName: notification.actor.displayName,
    action: isNotificationKind(kind) ? NOTIFICATION_ACTIONS[kind] : NOTIFICATION_FALLBACK_ACTION,
    target: notification.group.name,
  };
}

/**
 * Where a notification leads: its post, or a comment shown in place on the post's page
 * (`commentId` is a top-level comment; `replyId`, when set, is a reply in that comment's thread);
 * or, for a notification about the group itself, the group.
 */
export type NotificationDestination =
  | { kind: 'post'; postId: string; commentId: string | null; replyId: string | null }
  | { kind: 'group'; groupId: string };

/**
 * A kind the app doesn't know opens the post, as what its comment stands for isn't known, or the
 * group when it isn't about a post.
 */
export function notificationDestination(
  notification: Pick<
    ListedNotification,
    'kind' | 'group' | 'postId' | 'commentId' | 'commentParentId'
  >,
): NotificationDestination {
  const { postId, commentId, commentParentId } = notification;
  if (postId === null) return { kind: 'group', groupId: notification.group.id };
  if (commentId === null || !isNotificationKind(notification.kind)) {
    return { kind: 'post', postId, commentId: null, replyId: null };
  }
  return commentParentId === null
    ? { kind: 'post', postId, commentId, replyId: null }
    : { kind: 'post', postId, commentId: commentParentId, replyId: commentId };
}

/**
 * Something someone did that the caller is told about. Only notifications the caller can still
 * open are listed: one about a deleted post or comment, or in a group they can no longer read,
 * is left out (and not counted as unread).
 */
export interface Notification {
  id: string;
  kind: NotificationKind;
  /**
   * Who did it; for `poll_closed`, whoever closed the poll (its author when it closed by itself);
   * for `group_admin_appointed`, whoever appointed the recipient; for `required_group_added`,
   * whoever required the group.
   */
  actor: UserSummary;
  /** The group of the post it's about, or the group it's about (`group_admin_appointed`, `required_group_added`). */
  group: GroupRef;
  /** The post it's about; `null` for a notification about the group itself, which opens the group. */
  postId: string | null;
  /** The comment it's about: set for `comment_mention`, `post_comment`, `comment_reply` and `followed_post_comment`. */
  commentId: string | null;
  /** For a reply, the top-level comment whose thread it's in. */
  commentParentId: string | null;
  /** Plain text of the comment or post as it is now, at most 140 characters; render as text. `null` without one. */
  excerpt: string | null;
  createdAt: string;
  /** When the caller first marked it read; null while unread. */
  readAt: string | null;
}

/** `GET /me/notifications`, newest first. */
export type NotificationsPage = Page<Notification>;

/**
 * `GET /me/unread-counts`, and the answer to marking read: the badges' counts. The same shape as
 * the web app's `UnreadCounts`, so it can go straight to `UnreadCountsProvider`.
 */
export interface UnreadCounts {
  /** Up to 100, which stands for "99+": badges show "99+", and labels say "99+ unread". */
  notifications: number;
  /** Conversations with unread messages, up to 100, which stands for "99+" (see `CHAT_LIMITS`). */
  chat: number;
}

/**
 * `POST /me/notifications/read`. `upTo`: only notifications up to and including this one; pass
 * the newest one shown, so any that arrived since stay unread. Left out: all of them.
 */
export interface MarkNotificationsReadRequest {
  upTo?: string;
}

export const NOTIFICATION_LIMITS = {
  /** Longest `excerpt`, in characters (code points), "…" included. */
  excerptMaxLength: 140,
  /** Notifications are deleted after this many days, read or not. */
  retentionDays: 90,
  /** Marking read, one or all: requests a minute per person. */
  markReadPerMinute: 120,
  /** Unread counts stop here; it stands for "99+". */
  maxUnreadCount: 100,
} as const;
