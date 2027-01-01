import type {
  AcknowledgementEntry,
  AcknowledgementsPage,
  Announcement,
  AnnouncementViewer,
  PendingAnnouncements
} from '@beacon/core';
import {everyone, groupRefOf, owner, postId, summaryOf} from './fixtures';

// Company announcements (Altair), built on fixtures.ts.

/** Announcement IDs grow with `n`, as UUIDv7s grow with time: a higher `n` is a newer one. */
export function announcementId(n: number): string {
  return `0190a5d4-0000-7000-f000-${String(n).padStart(12, '0')}`;
}

/** What a reader who isn't its author, nor an owner or admin, may do with a live announcement. */
export function announcementViewerFixture(
  flags: Partial<AnnouncementViewer> = {}
): AnnouncementViewer {
  return {
    acknowledgedAt: null,
    canAcknowledge: true,
    canEnd: false,
    canUnpublish: false,
    canSeeReport: false,
    ...flags
  };
}

/**
 * A live announcement of post `n`, by Maya Lindqvist (the owner) in Everyone, asking to be
 * acknowledged, as a member sees it, unless `fields` say otherwise.
 */
export function announcementFixture(
  n: number,
  fields: Partial<Omit<Announcement, 'viewer'>> & {viewer?: Partial<AnnouncementViewer>} = {}
): Announcement {
  const {viewer, ...rest} = fields;
  return {
    id: announcementId(n),
    postId: postId(n),
    group: groupRefOf(everyone),
    author: summaryOf(owner),
    title: `Announcement number ${n}`,
    excerpt: `What announcement ${n} says.`,
    requiresAcknowledgement: true,
    publishedAt: new Date(Date.UTC(2026, 11, 30, 10, 0, n)).toISOString(),
    endedAt: null,
    report: null,
    ...rest,
    viewer: announcementViewerFixture(viewer)
  };
}

/** As its author (an owner) sees it: the report, and every action but acknowledging. */
export function authorsAnnouncementFixture(
  n: number,
  fields: Partial<Omit<Announcement, 'viewer'>> & {viewer?: Partial<AnnouncementViewer>} = {}
): Announcement {
  const {viewer, ...rest} = fields;
  return announcementFixture(n, {
    report: {audience: 40, acknowledged: 12},
    ...rest,
    viewer: {canAcknowledge: false, canEnd: true, canUnpublish: true, canSeeReport: true, ...viewer}
  });
}

export function pendingFixture(
  items: Announcement[],
  viewerCanPublish = false
): PendingAnnouncements {
  return {items, viewerCanPublish};
}

export function acknowledgementsPageFixture(
  items: AcknowledgementEntry[],
  {total = items.length, nextCursor = null}: {total?: number; nextCursor?: string | null} = {}
): AcknowledgementsPage {
  return {items, total, nextCursor};
}
