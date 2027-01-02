import {
  notificationDestination,
  notificationSummary,
  type ListedNotification
} from '@beacon/core';
import {commentHref, groupHref, postHref} from '../lib/links';
import type {NotificationItem} from '../ui/NotificationList';

/**
 * Where a row that opens nothing goes: the notifications page itself, since NotificationList's
 * rows are all links. Choosing it marks the notification read and stays put.
 */
const NOWHERE = '/notifications';

/**
 * Where a notification leads: its post, or its comment in place on the post's page; or the group,
 * for a notification about the group itself ("Ana made you an admin of Design", "Ana used their
 * admin rights to join Board"); or nowhere, for a moderation notification that has nothing the
 * reader may open ("A moderator removed your post in Design"). A kind this app doesn't know opens
 * the post, or the group when it isn't about a post.
 */
function hrefOf(notification: ListedNotification): NotificationItem['href'] {
  const destination = notificationDestination(notification);
  if (destination.kind === 'none') return NOWHERE;
  if (destination.kind === 'group') return groupHref(destination.groupId);
  const {postId, commentId, replyId} = destination;
  if (commentId === null) return postHref(postId);
  return commentHref(postId, commentId, replyId ?? undefined);
}

/**
 * A notification from the API as NotificationList shows it, worded as the mobile app words it
 * (see `notificationSummary`). Newer servers may send kinds this app doesn't know yet: they
 * still say who, and where ("was active in"). The moderation kinds name nobody: their actor's
 * name is empty, so the row shows the generic person and starts with what happened.
 */
export function notificationItem(notification: ListedNotification): NotificationItem {
  return {
    id: notification.id,
    ...notificationSummary(notification),
    actorId: notification.actor?.id,
    actorPhoto: notification.actor?.photo ?? null,
    excerpt: notification.excerpt ?? undefined,
    createdAt: notification.createdAt,
    isUnread: notification.readAt === null,
    href: hrefOf(notification)
  };
}
