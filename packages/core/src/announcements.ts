/**
 * Beacon company announcements (Altair): organisation owners and admins publish their own posts
 * in the company group as announcements, pinned for everyone else until they acknowledge them (or
 * dismiss them, when acknowledgement isn't required). Their author, owners and admins see who
 * has and who hasn't.
 *
 * Mirrors the contract in docs/plans/2027-01-01-altair-announcements.md. announcements.contract.ts
 * checks that these are exactly the types generated from the server's OpenAPI contract
 * (@beacon/api). All timestamps are RFC 3339 strings; all IDs are UUIDv7 strings.
 */

import type { Page, UserSummary } from './accounts';
import type { GroupRef } from './groups';

/** For an announcement's author and the organisation's owners and admins. */
export interface AnnouncementReport {
  /**
   * Who it's pinned for (or was, when it ended): active members of its group who joined before
   * it ended, except its author and sample data's made-up people. Worked out when asked, so
   * newcomers join it while it's live.
   */
  audience: number;
  /** Members of the audience who acknowledged it (or dismissed it). */
  acknowledged: number;
}

export interface AnnouncementViewer {
  /** When the caller acknowledged or dismissed it. */
  acknowledgedAt: string | null;
  /**
   * Live, and not the caller's own. Repeats are fine: offer "Acknowledge" (or "Dismiss", when
   * `requiresAcknowledgement` is false) while `acknowledgedAt` is null.
   */
  canAcknowledge: boolean;
  /** Live, and the caller is an organisation owner or admin. */
  canEnd: boolean;
  /** The caller is an organisation owner or admin. */
  canUnpublish: boolean;
  /** Its author, owners and admins: `report` is filled in. */
  canSeeReport: boolean;
}

/** `GET /announcements/{id}` and the lists. */
export interface Announcement {
  id: string;
  /** The post it announces, with the full text: link to `/posts/{postId}`. */
  postId: string;
  /** The company group. */
  group: GroupRef;
  /** The post's author, who published it. */
  author: UserSummary;
  title: string;
  /**
   * The start of the post as plain text, on one line, at most 280 characters and cut at a word
   * with "…". Empty for a post with only attachments.
   */
  excerpt: string;
  /** Acknowledge (`true`) or dismiss (`false`): both are `POST /announcements/{id}/acknowledge`. */
  requiresAcknowledgement: boolean;
  publishedAt: string;
  /** When it was ended (unpinned for everyone); null while live. */
  endedAt: string | null;
  /** Only when `viewer.canSeeReport`, and never in the pending list (banners don't show it). */
  report: AnnouncementReport | null;
  viewer: AnnouncementViewer;
}

/** `POST /announcements`: one of the caller's posts in the company group. */
export interface PublishAnnouncementRequest {
  postId: string;
  /** One line, 1 to 120 characters after trimming. */
  title: string;
  /** Defaults to true. */
  requiresAcknowledgement?: boolean;
}

/**
 * `GET /announcements/pending`: live announcements the caller can read, didn't publish and
 * hasn't acknowledged, newest published first (at most 3). The home feed pins them. Their
 * `report` is always null: `GET /announcements/{id}` has it.
 */
export interface PendingAnnouncements {
  items: Announcement[];
  /** Offer "Publish as announcement" on the caller's own posts in the company group. */
  viewerCanPublish: boolean;
}

/** `GET /announcements`: live and ended announcements, newest published first. */
export interface AnnouncementPage extends Page<Announcement> {
  viewerCanPublish: boolean;
}

/** `GET /announcements/{id}/acknowledgements?status=`: who has (newest first) or who hasn't (by name). */
export type AcknowledgementStatus = 'acknowledged' | 'pending';

export interface AcknowledgementEntry {
  user: UserSummary;
  /** Null in the pending list. */
  acknowledgedAt: string | null;
}

export interface AcknowledgementsPage extends Page<AcknowledgementEntry> {
  /** Everyone in this list, across pages. */
  total: number;
}

export const ANNOUNCEMENT_LIMITS = {
  titleMaxLength: 120,
  excerptMaxLength: 280,
  /** Live announcements at once, across the organisation. */
  maxLive: 3,
  /** Publishing, per person. */
  publishesPerHour: 10,
} as const;

// The server's rules for one-line names (crates/server/src/validate.rs, `required_line`), which
// titles follow.

/** Zero-width space, direction marks (Arabic letter mark too), embeddings, overrides and isolates, byte order mark. */
const INVISIBLE_FORMATTING = /[\u200b\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069\ufeff]/u;
/** The zero-width non-joiner and joiner, which draw nothing by themselves. */
const JOINERS_AND_SPACES = /^[\u200c\u200d\s]*$/u;
const CONTROL = /\p{Cc}/u;

/**
 * What's wrong with an announcement's title, or null: one line of 1 to 120 characters after
 * trimming, without control or invisible formatting characters. The web and mobile apps check it
 * before publishing, in the same words.
 */
export function announcementTitleError(value: string): string | null {
  if (INVISIBLE_FORMATTING.test(value)) return 'Remove invisible formatting characters.';
  const title = value.trim();
  if (CONTROL.test(title)) return 'Remove line breaks and other control characters.';
  if (JOINERS_AND_SPACES.test(title)) return 'Enter a title.';
  // Characters, not UTF-16 units, as the server counts them.
  if ([...title].length > ANNOUNCEMENT_LIMITS.titleMaxLength) {
    return `Use ${ANNOUNCEMENT_LIMITS.titleMaxLength} characters or fewer.`;
  }
  return null;
}

/**
 * The words for acknowledging, or for dismissing when it doesn't ask to be acknowledged:
 * "Acknowledged" and "acknowledged", or "Dismissed" and "dismissed". For reports and lists ("12 of
 * 40 acknowledged"), on the web and mobile alike.
 */
export function acknowledgementWords({
  requiresAcknowledgement,
}: Pick<Announcement, 'requiresAcknowledgement'>): { done: string; verb: string } {
  return requiresAcknowledgement
    ? { done: 'Acknowledged', verb: 'acknowledged' }
    : { done: 'Dismissed', verb: 'dismissed' };
}
