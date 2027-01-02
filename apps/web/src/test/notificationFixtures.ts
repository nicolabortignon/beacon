import type {Notification, NotificationsPage} from '@beacon/core';
import {commentId} from './engagementFixtures';
import {design, groupRefOf, member, postId, summaryOf} from './fixtures';

// Notifications (Alnilam), built on fixtures.ts and engagementFixtures.ts.

/** Notification IDs grow with `n`, as UUIDv7s grow with time: a higher `n` is a newer one. */
export function notificationId(n: number): string {
  return `0190a5d4-0000-7000-e000-${String(n).padStart(12, '0')}`;
}

/**
 * An unread notification: Theo Mensah mentioned the reader in a post in Design, unless `fields`
 * say otherwise. Comment kinds are about comment `n` unless `commentId` is given.
 */
export function notificationFixture(n: number, fields: Partial<Notification> = {}): Notification {
  const kind = fields.kind ?? 'post_mention';
  const isAboutComment = kind !== 'post_mention' && kind !== 'poll_closed';
  return {
    id: notificationId(n),
    kind,
    actor: summaryOf(member),
    group: groupRefOf(design),
    postId: postId(1),
    commentId: isAboutComment ? commentId(n) : null,
    commentParentId: null,
    excerpt: `Notification number ${n}`,
    moderation: null,
    createdAt: new Date(Date.UTC(2026, 11, 30, 11, 0, n)).toISOString(),
    readAt: null,
    ...fields
  };
}

/** `count` notifications, newest first, numbered down from `newest`. */
export function notificationsFixture(
  count: number,
  newest: number,
  fields?: Partial<Notification>
): Notification[] {
  return Array.from({length: count}, (_, index) => notificationFixture(newest - index, fields));
}

export function notificationsPageFixture(
  items: Notification[],
  nextCursor: string | null = null
): NotificationsPage {
  return {items, nextCursor};
}
