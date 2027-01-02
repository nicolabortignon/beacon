/**
 * Beacon notifications (Alnilam): mentions in posts and comments, comments on your posts and on
 * posts you follow, replies to your comments and closed polls, with unread counts and marking read;
 * and moderation outcomes (Eltanin part 3): what came of your report, and your content removed.
 *
 * Mirrors the contract in docs/plans/2027-01-01-alnilam-notifications.md, with following and
 * muting from docs/plans/2027-01-01-alpheratz-save-follow.md.
 * notifications.contract.ts checks that these are exactly the types generated from the server's
 * OpenAPI contract (@beacon/api). All timestamps are RFC 3339 strings; all IDs are UUIDv7
 * strings, in time order.
 */

import type { Page, UserSummary } from './accounts';
import type { GroupRef } from './groups';
import type { CaseOutcome, ReportedContentKind } from './moderation';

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
  | 'required_group_added'
  // Eltanin: a moderator decided a case the recipient reported. Names nobody.
  | 'report_resolved'
  // Eltanin: a moderator removed the recipient's post, comment or message. Names nobody.
  | 'content_removed'
  // Peacock: an organisation owner or admin joined a secret group the recipient is in, using their
  // admin rights. About the group: no post.
  | 'org_admin_joined';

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
  'report_resolved',
  'content_removed',
  'org_admin_joined',
];

/**
 * The kinds about a moderation decision (Eltanin): they name nobody (`actor` is null), say what was
 * decided in `moderation`, and open the content only for a dismissed report the reporter can still
 * read.
 */
export const MODERATION_NOTIFICATION_KINDS: readonly NotificationKind[] = [
  'report_resolved',
  'content_removed',
];

/**
 * What each kind says between the actor's name and the group's: "Ana mentioned you in Marketing".
 * The web and mobile apps word notifications the same way. A closed poll's actor is whoever closed
 * it, or its author when it closed by itself at the time they set. The moderation kinds name nobody:
 * theirs are the general words, used only if a notification comes without its `moderation`;
 * `moderationAction` words them in full from it.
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
  report_resolved: 'Your report was reviewed',
  content_removed: 'A moderator removed something you wrote',
  org_admin_joined: 'used their admin rights to join',
};

/** What was reported, as the moderation notifications name it. */
const CONTENT_NOUNS: Readonly<Record<ReportedContentKind, string>> = {
  post: 'post',
  comment: 'comment',
  message: 'message',
};

/**
 * A moderation notification's words, with the group to show in bold after them (`''` for none):
 * - to a reporter, "Your report was reviewed: the post was removed" (or "the comment", "the
 *   message"), "Your report was reviewed: the post is no longer there" when it was gone already
 *   (so the removal removed nothing), or "Your report was reviewed: no action was needed";
 * - to the author, "A moderator removed your post in **Engines**" (or "your comment"), "… in a
 *   group" when they can't see it now, and "A moderator removed your message in a chat".
 * Never the moderator, the reporters or the moderator's note.
 */
export function moderationAction(
  kind: 'report_resolved' | 'content_removed',
  moderation: NotificationModeration,
  group: Pick<GroupRef, 'name'> | null,
): { action: string; target: string } {
  const noun = CONTENT_NOUNS[moderation.contentKind];
  if (kind === 'report_resolved') {
    if (moderation.outcome === 'dismissed') {
      return { action: 'Your report was reviewed: no action was needed', target: '' };
    }
    return {
      action: moderation.contentGone
        ? `Your report was reviewed: the ${noun} is no longer there`
        : `Your report was reviewed: the ${noun} was removed`,
      target: '',
    };
  }
  if (moderation.contentKind === 'message') {
    return { action: `A moderator removed your ${noun} in a chat`, target: '' };
  }
  if (group === null) return { action: `A moderator removed your ${noun} in a group`, target: '' };
  return { action: `A moderator removed your ${noun} in`, target: group.name };
}

/**
 * What a kind the app doesn't know says (from a newer server than the app, such as an old phone
 * build that can't be made to update): "**Ana** was active in **Marketing**". It opens the post.
 * Showing it, rather than leaving it out, keeps the unread badge and "Mark all as read" right.
 */
export const NOTIFICATION_FALLBACK_ACTION = 'was active in';

/**
 * What a kind the app doesn't know says when it names nobody: "You have a new notification", then
 * "in **Marketing**" when it has a group.
 */
export const NOTIFICATION_FALLBACK_SENTENCE = 'You have a new notification';

const KNOWN_KINDS: ReadonlySet<unknown> = new Set(NOTIFICATION_KINDS);
const MODERATION_KINDS: ReadonlySet<unknown> = new Set(MODERATION_NOTIFICATION_KINDS);

/** Whether the app knows this kind, and has words for it. */
export function isNotificationKind(value: unknown): value is NotificationKind {
  return KNOWN_KINDS.has(value);
}

/** Whether it's about a moderation decision (`report_resolved`, `content_removed`): it names nobody. */
export function isModerationNotification(notification: {
  kind: NotificationKind | 'unknown' | string;
}): notification is { kind: 'report_resolved' | 'content_removed' } {
  return MODERATION_KINDS.has(notification.kind);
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
 * "**Ana** mentioned you in **Marketing**". A part that's `''` is left out: the moderation kinds
 * have no actor ("A moderator removed your post in **Engines**"), and some have no group.
 */
export interface NotificationSummary {
  /** Who did it; `''` when it names nobody (the moderation kinds). */
  actorName: string;
  action: string;
  /** The group's name; `''` when there's none to show. */
  target: string;
}

/**
 * A kind the app doesn't know gets `NOTIFICATION_FALLBACK_ACTION` (or, naming nobody,
 * `NOTIFICATION_FALLBACK_SENTENCE`), even passed through unparsed.
 */
export function notificationSummary(
  notification: Pick<ListedNotification, 'kind' | 'actor' | 'group'> &
    Partial<Pick<ListedNotification, 'moderation'>>,
): NotificationSummary {
  const { kind, actor, group } = notification;
  const moderation = notification.moderation ?? null;
  if (isModerationNotification(notification)) {
    if (moderation === null) {
      return { actorName: '', action: NOTIFICATION_ACTIONS[notification.kind], target: '' };
    }
    return { actorName: '', ...moderationAction(notification.kind, moderation, group) };
  }
  const groupName = group?.name ?? '';
  if (isNotificationKind(kind)) {
    return { actorName: actor?.displayName ?? '', action: NOTIFICATION_ACTIONS[kind], target: groupName };
  }
  if (actor === null) {
    return {
      actorName: '',
      action: groupName === '' ? NOTIFICATION_FALLBACK_SENTENCE : `${NOTIFICATION_FALLBACK_SENTENCE} in`,
      target: groupName,
    };
  }
  return { actorName: actor.displayName, action: NOTIFICATION_FALLBACK_ACTION, target: groupName };
}

/**
 * Where a notification leads: its post, or a comment shown in place on the post's page
 * (`commentId` is a top-level comment; `replyId`, when set, is a reply in that comment's thread);
 * or, for a notification about the group itself, the group; or nowhere (`none`): a moderation
 * notification, unless it's a dismissed report the reporter can still read.
 */
export type NotificationDestination =
  | { kind: 'post'; postId: string; commentId: string | null; replyId: string | null }
  | { kind: 'group'; groupId: string }
  | { kind: 'none' };

/**
 * A kind the app doesn't know opens the post, as what its comment stands for isn't known, or the
 * group when it isn't about a post (nothing without either).
 */
export function notificationDestination(
  notification: Pick<
    ListedNotification,
    'kind' | 'group' | 'postId' | 'commentId' | 'commentParentId'
  >,
): NotificationDestination {
  const { postId, commentId, commentParentId, group } = notification;
  if (postId === null) {
    if (isModerationNotification(notification) || group === null) return { kind: 'none' };
    return { kind: 'group', groupId: group.id };
  }
  if (commentId === null || !isNotificationKind(notification.kind)) {
    return { kind: 'post', postId, commentId: null, replyId: null };
  }
  return commentParentId === null
    ? { kind: 'post', postId, commentId, replyId: null }
    : { kind: 'post', postId, commentId: commentParentId, replyId: commentId };
}

/** What a moderation notification is about: what was reported, and what the moderator decided. */
export interface NotificationModeration {
  contentKind: ReportedContentKind;
  /** Always `removed` for `content_removed`. */
  outcome: CaseOutcome;
  /**
   * The content was gone already when the moderator decided (its author had deleted it, or it went
   * with its post, thread or conversation), so the removal removed nothing. Only ever `true` on a
   * `report_resolved` whose outcome is `removed`.
   */
  contentGone: boolean;
}

/**
 * Something someone did that the caller is told about, or a moderation decision about their report
 * or their content. Only notifications the caller can still open are listed: one about a deleted
 * post or comment, or in a group they can no longer read, is left out (and not counted as unread).
 * The moderation kinds always show, with only what the caller may see now.
 */
export interface Notification {
  id: string;
  kind: NotificationKind;
  /**
   * Who did it; for `poll_closed`, whoever closed the poll (its author when it closed by itself);
   * for `group_admin_appointed`, whoever appointed the recipient; for `required_group_added`,
   * whoever required the group; for `org_admin_joined`, the owner or admin who joined it. `null`
   * for the moderation kinds, which name nobody.
   */
  actor: UserSummary | null;
  /**
   * The group of the post it's about, or the group it's about (`group_admin_appointed`,
   * `required_group_added`, `org_admin_joined`). For the moderation kinds, the content's group while the caller can
   * see it: `null` for a chat message, or a group they can't see now.
   */
  group: GroupRef | null;
  /**
   * The post it's about; `null` for a notification about the group itself, which opens the group.
   * For the moderation kinds, set only for a dismissed report the caller can still read.
   */
  postId: string | null;
  /** The comment it's about: set for `comment_mention`, `post_comment`, `comment_reply` and `followed_post_comment` (and a dismissed report of a comment). */
  commentId: string | null;
  /** For a reply, the top-level comment whose thread it's in. */
  commentParentId: string | null;
  /** Plain text of the comment or post as it is now, at most 140 characters; render as text. `null` without one. */
  excerpt: string | null;
  /** For `report_resolved` and `content_removed`, what was reported and decided; `null` otherwise. */
  moderation: NotificationModeration | null;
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
