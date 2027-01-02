// Pure ConversationListItem logic (no React Native runtime imports, so it can be unit-tested in Node).

import { avatarRowWidth, type AvatarGroupSize } from './avatarGroupModel';
import { presenceLabel } from './avatarModel';
import { formatBadgeCount, unreadLabel } from './badgeModel';
import { tombstoneText, type ChatMessageDeletion } from './chatThreadModel';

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

/** A one-to-one's avatar diameter in the list. */
export const CONVERSATION_AVATAR_SIZE = 40;

/**
 * A group's avatars: S2's size 20, up to three of them, "+N" under them. S2's row with "+N" after
 * it would push a group's name to the right, out of line with the others.
 */
export const GROUP_AVATAR_SIZE: AvatarGroupSize = 20;
export const GROUP_AVATAR_MAX = 3;

/**
 * The row's leading slot, the same width in every row so names line up down the list: three 20pt
 * avatars with S2's quarter overlap are 50pt wide, and fill it; a one-to-one's 40pt avatar sits
 * centred in it. "+N" in Geist Mono 12 is 16pt tall, so a group (36pt) is no taller than a
 * one-to-one's avatar.
 */
export const CONVERSATION_AVATAR_SLOT = Math.max(CONVERSATION_AVATAR_SIZE, avatarRowWidth(GROUP_AVATAR_MAX, GROUP_AVATAR_SIZE));

export interface GroupAvatar<P> {
  /** The members to show first, as the server lists them (those there longest first). */
  readonly people: readonly P[];
  /** Everyone but the reader, whom "+N" counts from. */
  readonly total: number;
}

/**
 * What a group's avatars stand for: its listed members, and all the others, counted from
 * `memberCount`, which includes the reader (a group of 20 is the reader and 19 others). Null for a
 * one-to-one (no `members`) and for a group with no one else in it, whose row shows one avatar.
 */
export function groupAvatar<P>(members: readonly P[] | undefined, memberCount: number | undefined): GroupAvatar<P> | null {
  if (members === undefined || members.length === 0) return null;
  const others = memberCount === undefined || !Number.isFinite(memberCount) ? members.length : Math.floor(memberCount) - 1;
  return { people: members, total: Math.max(members.length, others) };
}

/** "20 people", "1 person": a group's size, the reader included. Empty for a count that isn't one. */
export function memberCountLabel(memberCount: number | undefined): string {
  if (memberCount === undefined || !Number.isInteger(memberCount) || memberCount <= 0) return '';
  return memberCount === 1 ? '1 person' : `${memberCount} people`;
}

/** What the row shows of the last message. */
export interface ConversationPreview {
  readonly text: string;
  /** It was deleted: `text` is what its tombstone says, set as the thread sets it (Geist Mono). */
  readonly isTombstone: boolean;
}

/**
 * The last message as the row shows it: what its tombstone says when it was deleted ("Removed by a
 * moderator", or "This message was deleted", as in the thread), otherwise its excerpt. Null when
 * there's nothing to show.
 */
export function conversationPreview(excerpt: string | null | undefined, lastMessageDeletion?: ChatMessageDeletion): ConversationPreview | null {
  const tombstone = lastMessageDeletion === undefined ? null : tombstoneText(lastMessageDeletion);
  if (tombstone !== null) return { text: tombstone, isTombstone: true };
  const text = excerpt?.trim() ?? '';
  return text === '' ? null : { text, isTombstone: false };
}

export interface ConversationLabelParts {
  readonly name: string;
  /** A group's number of people, the reader included; left out for a one-to-one. */
  readonly memberCount?: number;
  readonly unreadCount: number;
  /** As `conversationTime` gives it; left out when empty. */
  readonly time: string;
  readonly excerpt?: string | null;
  /** How the last message was deleted, when it was: the label says so in place of the excerpt. */
  readonly lastMessageDeletion?: ChatMessageDeletion;
  /** A one-to-one's other person is active now (Betelgeuse): said after their name. Groups show no dot. */
  readonly isActive?: boolean;
}

/**
 * One accessible name for the row: "Design team, 20 people, 3 unread, 5 minutes ago. Ada: see you
 * at 3". A group's size, which its avatars' "+N" shows the eye; the count as the badge shows it
 * ("99+ unread" from 100), and none when nothing is unread; the last message, when there is one,
 * after a full stop: its excerpt, or what its tombstone says ("… 10 minutes ago. Removed by a
 * moderator"). A one-to-one whose other person is active says so after their name, as the dot
 * on their avatar shows: "Ada Lovelace, active now, 2 unread, 5 minutes ago. see you at 3".
 */
export function conversationLabel({ name, memberCount, unreadCount, time, excerpt, lastMessageDeletion, isActive = false }: ConversationLabelParts): string {
  const people = memberCountLabel(memberCount);
  const who = people === '' ? presenceLabel(name, isActive) : `${name}, ${people}`;
  const summary = [unreadLabel(who, unreadCount), time].filter((part) => part !== '').join(', ');
  const preview = conversationPreview(excerpt, lastMessageDeletion);
  return preview !== null ? `${summary}. ${preview.text}` : summary;
}
