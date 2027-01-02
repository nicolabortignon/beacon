// Pure ConversationListItem logic (no React Native runtime imports, so it can be unit-tested in Node).

import { formatBadgeCount, unreadLabel } from './badgeModel';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * How long ago a conversation was last active, as the notifications list says it: "just now",
 * "5 minutes ago", "1 hour ago", "yesterday", "3 days ago", then "on 12 Dec 2026" (in the device's
 * time zone). A time ahead of a fast clock is just now; an unreadable one is empty. The same rules as
 * the mobile app's `formatTimeAgo`, which formats NotificationListItem's time.
 */
export function conversationTime(lastActivityAt: string, now: Date | number): string {
  const time = Date.parse(lastActivityAt);
  if (Number.isNaN(time)) return '';
  const elapsed = Math.max(0, (now instanceof Date ? now.getTime() : now) - time);
  if (elapsed < 2 * MINUTE_MS) return 'just now';
  if (elapsed < HOUR_MS) return `${Math.floor(elapsed / MINUTE_MS)} minutes ago`;
  if (elapsed < DAY_MS) {
    const hours = Math.floor(elapsed / HOUR_MS);
    return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
  }
  if (elapsed < 2 * DAY_MS) return 'yesterday';
  if (elapsed < 7 * DAY_MS) return `${Math.floor(elapsed / DAY_MS)} days ago`;
  const date = new Date(time);
  return `on ${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

/** Whether the row shows as unread (bold name, badge): for every count the badge shows. */
export function hasUnread(unreadCount: number): boolean {
  return formatBadgeCount(unreadCount) !== null;
}

export interface ConversationLabelParts {
  readonly name: string;
  readonly unreadCount: number;
  /** As `conversationTime` gives it; left out when empty. */
  readonly time: string;
  readonly excerpt?: string | null;
}

/**
 * One accessible name for the row: "Design team, 3 unread, 5 minutes ago. Ada: see you at 3". The
 * count as the badge shows it ("99+ unread" from 100), and none when nothing is unread; the excerpt,
 * when there is one, after a full stop.
 */
export function conversationLabel({ name, unreadCount, time, excerpt }: ConversationLabelParts): string {
  const summary = [unreadLabel(name, unreadCount), time].filter((part) => part !== '').join(', ');
  const text = excerpt?.trim() ?? '';
  return text !== '' ? `${summary}. ${text}` : summary;
}
