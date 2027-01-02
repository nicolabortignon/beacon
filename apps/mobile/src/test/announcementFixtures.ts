// Company announcements (Altair) for the app's tests. Only tests import this file.

import type { AcknowledgementEntry, Announcement, AnnouncementViewer, PendingAnnouncements } from '@beacon/core';

/** Announcement IDs grow with `n`, as UUIDv7s grow with time: a higher `n` is a newer one. */
export function announcementId(n: number): string {
  return `0190a5d4-0000-7000-f000-${String(n).padStart(12, '0')}`;
}

export const COMPANY_GROUP = { id: 'g-everyone', name: 'Everyone', privacy: 'open' as const };
export const MAYA = { id: 'u-maya', displayName: 'Maya Lindqvist', jobTitle: 'CEO', department: null, photo: null };

/** What a reader who isn't its author, nor an owner or admin, may do with a live announcement. */
export function announcementViewerFixture(flags: Partial<AnnouncementViewer> = {}): AnnouncementViewer {
  return { acknowledgedAt: null, canAcknowledge: true, canEnd: false, canUnpublish: false, canSeeReport: false, ...flags };
}

type Fields = Partial<Omit<Announcement, 'viewer'>> & { viewer?: Partial<AnnouncementViewer> };

/**
 * A live announcement of post `p-n`, by Maya (an owner) in Everyone, asking to be acknowledged, as a
 * member sees it, unless `fields` say otherwise.
 */
export function announcementFixture(n: number, fields: Fields = {}): Announcement {
  const { viewer, ...rest } = fields;
  return {
    id: announcementId(n),
    postId: `p-${n}`,
    group: COMPANY_GROUP,
    author: MAYA,
    title: `Announcement number ${n}`,
    excerpt: `What announcement ${n} says.`,
    requiresAcknowledgement: true,
    publishedAt: new Date(Date.UTC(2026, 11, 30, 10, 0, n)).toISOString(),
    endedAt: null,
    report: null,
    ...rest,
    viewer: announcementViewerFixture(viewer),
  };
}

/** As its author (an owner) sees it: the report, and every action but acknowledging. */
export function authorsAnnouncementFixture(n: number, fields: Fields = {}): Announcement {
  const { viewer, ...rest } = fields;
  return announcementFixture(n, {
    report: { audience: 40, acknowledged: 12 },
    ...rest,
    viewer: { canAcknowledge: false, canEnd: true, canUnpublish: true, canSeeReport: true, ...viewer },
  });
}

export function pendingFixture(items: Announcement[], viewerCanPublish = false): PendingAnnouncements {
  return { items, viewerCanPublish };
}

export function acknowledgementFixture(n: number, acknowledgedAt: string | null = '2027-01-01T09:00:00Z'): AcknowledgementEntry {
  return { user: { id: `u-${n}`, displayName: `Person ${n}`, jobTitle: null, department: null, photo: null }, acknowledgedAt };
}
