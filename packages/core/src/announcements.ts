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
