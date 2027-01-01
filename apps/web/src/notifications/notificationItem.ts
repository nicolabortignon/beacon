import type {Notification, NotificationKind} from '@beacon/core';
import {commentHref, postHref} from '../lib/links';
import type {NotificationItem} from '../ui/NotificationList';

/**
 * What each kind says after the actor's name, before the group's: "Ana mentioned you in
 * Marketing". A closed poll's actor is whoever closed it, or its author when it closed by itself
 * at the time they set.
 */
const ACTIONS: Readonly<Record<NotificationKind, string>> = {
  post_mention: 'mentioned you in',
  comment_mention: 'mentioned you in a comment in',
  post_comment: 'commented on your post in',
  comment_reply: 'replied to your comment in',
  poll_closed: 'closed a poll you voted in, in'
};

/** For a kind the server has added since this app was built: still who, and where. */
const UNKNOWN_ACTION = 'was active in';

/** Where a notification leads: its post, or its comment in place on the post's page. */
function hrefOf({postId, commentId, commentParentId}: Notification): NotificationItem['href'] {
  if (commentId === null) return postHref(postId);
  return commentParentId === null
    ? commentHref(postId, commentId)
    : commentHref(postId, commentParentId, commentId);
}

/** A notification from the API as NotificationList shows it. */
export function notificationItem(notification: Notification): NotificationItem {
  return {
    id: notification.id,
    actorName: notification.actor.displayName,
    // Newer servers may send kinds this app doesn't know yet.
    action: ACTIONS[notification.kind] ?? UNKNOWN_ACTION,
    target: notification.group.name,
    excerpt: notification.excerpt ?? undefined,
    createdAt: notification.createdAt,
    isUnread: notification.readAt === null,
    href: hrefOf(notification)
  };
}
