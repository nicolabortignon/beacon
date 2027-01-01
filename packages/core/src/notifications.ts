/**
 * Beacon notifications (Alnilam): mentions in posts and comments, comments on your posts,
 * replies to your comments and closed polls, with unread counts and marking read.
 *
 * Mirrors the contract in docs/plans/2027-01-01-alnilam-notifications.md.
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
  | 'poll_closed';

/** Every kind. `NOTIFICATION_ACTIONS` words each one. */
export const NOTIFICATION_KINDS: readonly NotificationKind[] = [
  'post_mention',
  'comment_mention',
  'post_comment',
  'comment_reply',
  'poll_closed',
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
};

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

export function notificationSummary(
  notification: Pick<Notification, 'kind' | 'actor' | 'group'>,
): NotificationSummary {
  return {
    actorName: notification.actor.displayName,
    action: NOTIFICATION_ACTIONS[notification.kind],
    target: notification.group.name,
  };
}

/**
 * Where a notification leads: its post, or a comment shown in place on the post's page.
 * `commentId` is a top-level comment; `replyId`, when set, is a reply in that comment's thread.
 */
export interface NotificationDestination {
  postId: string;
  commentId: string | null;
  replyId: string | null;
}

export function notificationDestination(
  notification: Pick<Notification, 'postId' | 'commentId' | 'commentParentId'>,
): NotificationDestination {
  const { postId, commentId, commentParentId } = notification;
  if (commentId === null) return { postId, commentId: null, replyId: null };
  return commentParentId === null
    ? { postId, commentId, replyId: null }
    : { postId, commentId: commentParentId, replyId: commentId };
}

/**
 * Something someone did that the caller is told about. Only notifications the caller can still
 * open are listed: one about a deleted post or comment, or in a group they can no longer read,
 * is left out (and not counted as unread).
 */
export interface Notification {
  id: string;
  kind: NotificationKind;
  /** Who did it; for `poll_closed`, whoever closed the poll (its author when it closed by itself). */
  actor: UserSummary;
  /** The group of the post it's about. */
  group: GroupRef;
  postId: string;
  /** The comment it's about: set for `comment_mention`, `post_comment` and `comment_reply`. */
  commentId: string | null;
  /** For a reply, the top-level comment whose thread it's in. */
  commentParentId: string | null;
  /** Plain text of the comment or post as it is now, at most 140 characters; render as text. */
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
  /** Up to 100, which stands for "99+": badges show 99+, and labels say "more than 99". */
  notifications: number;
  /** 0 until chat arrives. */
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
