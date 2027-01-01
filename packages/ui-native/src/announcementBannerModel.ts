// Pure AnnouncementBanner logic (no React Native runtime imports, so it can be unit-tested in Node).

import type { ButtonVariant } from './buttonStyle';
import { combinedLabel } from './componentModel';

/** The eyebrow above the title. */
export const ANNOUNCEMENT_EYEBROW = 'Announcement';

/**
 * What a screen reader should hear once an acknowledgement has succeeded. The banner leaves the list
 * then, so it can't say it itself: the screen announces it, queued, e.g.
 * `AccessibilityInfo.announceForAccessibilityWithOptions(ANNOUNCEMENT_ACKNOWLEDGED_MESSAGE, { queue: true })`.
 */
export const ANNOUNCEMENT_ACKNOWLEDGED_MESSAGE = 'Announcement acknowledged';

/**
 * Acknowledge is a neutral (primary) button, not the accent: each view has one accent element
 * (design decision 6), and a feed can pin several announcements.
 */
export const ACKNOWLEDGE_VARIANT: ButtonVariant = 'primary';

/** The meta line: "Ada Lovelace · Facilities · 5 minutes ago". */
export function announcementMeta(authorName: string, groupName: string | null | undefined, time: string): string {
  return [authorName, groupName, time].filter((part): part is string => part !== null && part !== undefined && part.trim() !== '').join(' · ');
}

export interface AnnouncementLabelParts {
  readonly title: string;
  readonly authorName: string;
  readonly groupName?: string | null;
  readonly time: string;
  readonly excerpt: string;
}

/** The accessible name of the part that opens the announcement: its visible text, in reading order. */
export function announcementLabel({ title, authorName, groupName, time, excerpt }: AnnouncementLabelParts): string {
  return combinedLabel([ANNOUNCEMENT_EYEBROW, title, authorName, groupName, time, excerpt]);
}

/**
 * The Acknowledge button's accessible name: the visible label first (so voice control finds it), then
 * the title, so a list of buttons read out of context still tells the banners apart.
 */
export function acknowledgeLabel(title: string): string {
  return combinedLabel(['Acknowledge', title]);
}
