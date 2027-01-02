// Pure AnnouncementBanner logic (no React Native runtime imports, so it can be unit-tested in Node).

import type { ButtonVariant } from './buttonStyle';
import { combinedLabel, type StatusVariant } from './componentModel';

/** The kind, in a badge above the title. */
export const ANNOUNCEMENT_EYEBROW = 'Announcement';

/**
 * The kind's badge is neutral, as on the web (S2 `Badge variant="neutral" fillStyle="subtle"`): a
 * category, not a status, and never blue beside the one accent action.
 */
export const ANNOUNCEMENT_KIND_VARIANT: StatusVariant = 'neutral';

/**
 * What a screen reader should hear once an acknowledgement has succeeded. The banner leaves the list
 * then, so it can't say it itself: the screen announces it, queued, e.g.
 * `AccessibilityInfo.announceForAccessibilityWithOptions(ANNOUNCEMENT_ACKNOWLEDGED_MESSAGE, { queue: true })`.
 */
export const ANNOUNCEMENT_ACKNOWLEDGED_MESSAGE = 'Announcement acknowledged';

/** The same, for an announcement that was dismissed rather than acknowledged. */
export const ANNOUNCEMENT_DISMISSED_MESSAGE = 'Announcement dismissed';

/**
 * The button's label: "Acknowledge", or "Dismiss" for an announcement that doesn't ask to be
 * acknowledged (the server's `requiresAcknowledgement`). Both send the same request.
 */
export function announcementActionLabel(requiresAcknowledgement: boolean): 'Acknowledge' | 'Dismiss' {
  return requiresAcknowledgement ? 'Acknowledge' : 'Dismiss';
}

/** What the screen announces once the banner has gone, queued (see ANNOUNCEMENT_ACKNOWLEDGED_MESSAGE). */
export function announcementDoneMessage(requiresAcknowledgement: boolean): string {
  return requiresAcknowledgement ? ANNOUNCEMENT_ACKNOWLEDGED_MESSAGE : ANNOUNCEMENT_DISMISSED_MESSAGE;
}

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
export function acknowledgeLabel(title: string, requiresAcknowledgement = true): string {
  return combinedLabel([announcementActionLabel(requiresAcknowledgement), title]);
}
