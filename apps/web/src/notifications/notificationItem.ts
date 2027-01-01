import {
  notificationDestination,
  notificationSummary,
  type ListedNotification
} from '@beacon/core';
import {commentHref, postHref} from '../lib/links';
import type {NotificationItem} from '../ui/NotificationList';

/**
 * Where a notification leads: its post, or its comment in place on the post's page. A kind this
 * app doesn't know opens the post.
 */
function hrefOf(notification: ListedNotification): NotificationItem['href'] {
  const {postId, commentId, replyId} = notificationDestination(notification);
  if (commentId === null) return postHref(postId);
  return commentHref(postId, commentId, replyId ?? undefined);
}

/**
 * A notification from the API as NotificationList shows it, worded as the mobile app words it
 * (see `notificationSummary`). Newer servers may send kinds this app doesn't know yet: they
 * still say who, and where ("was active in").
 */
export function notificationItem(notification: ListedNotification): NotificationItem {
  return {
    id: notification.id,
    ...notificationSummary(notification),
    actorId: notification.actor.id,
    excerpt: notification.excerpt ?? undefined,
    createdAt: notification.createdAt,
    isUnread: notification.readAt === null,
    href: hrefOf(notification)
  };
}
