import {NotificationBadge} from '@react-spectrum/s2';
import {createContext, type ReactNode, useContext} from 'react';
import {VisuallyHidden} from 'react-aria-components';

/** How many chats and notifications the signed-in person hasn't read yet. */
export interface UnreadCounts {
  readonly chat: number;
  readonly notifications: number;
}

const NOTHING_UNREAD: UnreadCounts = {chat: 0, notifications: 0};

const UnreadCountsContext = createContext<UnreadCounts>(NOTHING_UNREAD);

/**
 * Gives the app shell its unread counts, for the badges in the navigation. Whatever keeps the
 * counts (the notifications feature, from realtime events) mounts this above the router.
 */
export function UnreadCountsProvider({
  value,
  children
}: {
  value: UnreadCounts;
  children: ReactNode;
}) {
  return <UnreadCountsContext value={value}>{children}</UnreadCountsContext>;
}

/** The unread counts, or zero everywhere when no provider has them yet. */
export function useUnreadCounts(): UnreadCounts {
  return useContext(UnreadCountsContext);
}

/** A count as a badge can show it: whole and positive, or 0 for nothing unread. */
export function unreadCount(count: number): number {
  const whole = Math.floor(count);
  return whole > 0 ? whole : 0;
}

/**
 * The server stops counting at this many, which means "more than 99": badges show 99+, and so do
 * the names that go with them.
 */
export const UNREAD_COUNT_CAP = 100;

/**
 * The accessible name of something with an unread badge: "Chat, 3 unread", or "Notifications,
 * 99+ unread" at the server's cap, as the badge shows it; just the label when nothing is unread.
 * `counts` says what the count counts when it isn't unread things: "Reports, 3 open".
 */
export function unreadLabel(label: string, count: number, counts = 'unread'): string {
  const unread = unreadCount(count);
  if (unread === 0) return label;
  return `${label}, ${unread >= UNREAD_COUNT_CAP ? '99+' : unread} ${counts}`;
}

/**
 * What Admin's count counts for owners and admins, whose Reports is one of Admin's tabs: the
 * `counts` of "Admin, 1 open report" or "Admin, 3 open reports".
 */
export function openReports(count: number): string {
  return unreadCount(count) === 1 ? 'open report' : 'open reports';
}

// A count is a value, so it's Geist Mono at 12px, as Beacon's type rules have it; S2's badge would
// set it in the text face at 11-12px. Its L size is 16px tall, one line of that.
const MONO_COUNT = {fontFamily: 'var(--beacon-font-mono)', fontSize: 12};

/**
 * S2's notification badge with a count ("3", "99+"), or nothing when nothing is unread. It's
 * hidden from screen readers: the control it sits on says the count in its name, via
 * `unreadLabel`. `className` places it (the S2 badge itself drops `aria-hidden`, so a wrapper
 * carries it).
 */
export function UnreadBadge({count, className}: {count: number; className?: string}) {
  const unread = unreadCount(count);
  if (unread === 0) return null;
  return (
    <span aria-hidden className={className}>
      <NotificationBadge value={unread} size="L" UNSAFE_style={MONO_COUNT} />
    </span>
  );
}

/**
 * A visible label whose accessible text includes the unread count: "Chat" on screen, "Chat,
 * 3 unread" to screen readers. For controls named by their text, as S2's side navigation links
 * are. The whole name is one string for screen readers, so no browser puts a space before the
 * comma. Just the label when nothing is unread.
 */
export function LabelWithUnread({
  label,
  count,
  counts
}: {
  label: string;
  count: number;
  /** What the count counts, when it isn't unread things (see `unreadLabel`). */
  counts?: string;
}) {
  if (unreadCount(count) === 0) return label;
  return (
    <>
      <span aria-hidden>{label}</span>
      <VisuallyHidden elementType="span">{unreadLabel(label, count, counts)}</VisuallyHidden>
    </>
  );
}
