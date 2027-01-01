// Company announcements without React: the reader's pending announcements in one store the whole app
// shares (pinned on Home, and whether the reader may publish), acknowledging them, and what the
// banners, the publish form, the report and the list say. Pure, so it can be unit-tested in Node. The
// words follow the web app's (apps/web/src/announcements), and the title rules and
// `acknowledgementWords` are shared with it through @beacon/core.

import {
  ANNOUNCEMENT_LIMITS,
  acknowledgementWords,
  announcementTitleError,
  type AcknowledgementStatus,
  type Announcement,
  type AnnouncementReport,
  type PendingAnnouncements,
  type Post,
  type PublishAnnouncementRequest,
} from '@beacon/core';
import { endsSession, type ApiError } from './api';
import { formFailure, type FormFailure } from './forms';
import { apiErrorMessage, failureDialog, retryAfterText, type ErrorMessage } from './messages';
import { formatTimeAgo, parseTime } from './time';
import type { FieldErrors } from './validation';

/**
 * How often the pinned announcements are checked while Home is on screen and the app in the
 * foreground and the realtime stream isn't live; while it is, the stream's `announcement.*` events
 * call `invalidate()`, and this check runs every five minutes as a fallback.
 */
export const PENDING_ANNOUNCEMENTS_REFRESH_MS = 60_000;

// The store

export interface AnnouncementsSnapshot {
  /** The reader's pending announcements, newest published first, and whether they may publish; null before the first answer. */
  readonly pending: PendingAnnouncements | null;
  /** Announcements being acknowledged (or dismissed) right now, by ID. */
  readonly acknowledging: ReadonlySet<string>;
  /** The company group's ID, once known: announcements are only ever made from its posts. */
  readonly companyGroupId: string | null;
}

export interface AnnouncementsStore {
  /** The latest snapshot. The same object until something changes. */
  readonly snapshot: () => AnnouncementsSnapshot;
  /** Called whenever the snapshot changes. Returns the unsubscribe function. */
  readonly subscribe: (listener: () => void) => () => void;
  /** Call before fetching the pending list, and pass what it returns to `fetched`. */
  readonly beginFetch: () => number;
  /** A fetch's answer. Ignored if an acknowledgement was recorded since it began: it would bring it back. */
  readonly fetched: (token: number, pending: PendingAnnouncements) => void;
  /** Marks it as being acknowledged, so its banner shows progress; false when it already is. */
  readonly beginAcknowledging: (id: string) => boolean;
  /** The server recorded it, or it had gone anyway: it leaves the pending list. */
  readonly acknowledged: (id: string) => void;
  /** It wasn't recorded: it stays, no longer in progress. */
  readonly acknowledgeFailed: (id: string) => void;
  readonly learnCompanyGroup: (groupId: string) => void;
  /**
   * Announcements may have changed on the server: the pending list is fetched again. The realtime
   * stream's `announcement.published`, `.ended` and `.acknowledged` events only need this.
   */
  readonly invalidate: () => void;
  /** Called on `invalidate`. Returns the unsubscribe function. */
  readonly onInvalidate: (listener: () => void) => () => void;
  /** Signed out: the announcements were someone else's. */
  readonly clear: () => void;
}

const EMPTY: AnnouncementsSnapshot = { pending: null, acknowledging: new Set(), companyGroupId: null };

export function createAnnouncementsStore(): AnnouncementsStore {
  let current = EMPTY;
  // Bumped whenever an announcement leaves the list here, so a fetch that began before can't bring it back.
  let version = 0;
  const listeners = new Set<() => void>();
  const invalidations = new Set<() => void>();

  const write = (next: AnnouncementsSnapshot) => {
    if (next === current) return;
    current = next;
    // A listener that unsubscribes while handling a change doesn't skip the others.
    for (const listener of [...listeners]) listener();
  };
  const withoutAcknowledging = (id: string): ReadonlySet<string> => {
    const acknowledging = new Set(current.acknowledging);
    acknowledging.delete(id);
    return acknowledging;
  };

  return {
    snapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    beginFetch: () => version,
    fetched: (token, pending) => {
      if (token !== version) return;
      write({ ...current, pending, companyGroupId: pending.items[0]?.group.id ?? current.companyGroupId });
    },
    beginAcknowledging: (id) => {
      if (current.acknowledging.has(id)) return false;
      write({ ...current, acknowledging: new Set([...current.acknowledging, id]) });
      return true;
    },
    acknowledged: (id) => {
      version += 1;
      const { pending } = current;
      write({
        ...current,
        pending: pending === null ? null : { ...pending, items: pending.items.filter((item) => item.id !== id) },
        acknowledging: withoutAcknowledging(id),
      });
    },
    acknowledgeFailed: (id) => {
      if (current.acknowledging.has(id)) write({ ...current, acknowledging: withoutAcknowledging(id) });
    },
    learnCompanyGroup: (groupId) => {
      if (current.companyGroupId !== groupId) write({ ...current, companyGroupId: groupId });
    },
    invalidate: () => {
      for (const listener of [...invalidations]) listener();
    },
    onInvalidate: (listener) => {
      invalidations.add(listener);
      return () => {
        invalidations.delete(listener);
      };
    },
    clear: () => {
      version += 1;
      write(EMPTY);
    },
  };
}

/** The app's one store. */
export const announcementsStore: AnnouncementsStore = createAnnouncementsStore();

// The banners on Home

/** What the native AnnouncementBanner shows for an announcement, apart from its handlers. */
export interface AnnouncementBannerContent {
  readonly title: string;
  readonly authorName: string;
  readonly groupName: string;
  /** "5 minutes ago"; empty when the server sent no time it can read. */
  readonly time: string;
  readonly excerpt: string;
  readonly requiresAcknowledgement: boolean;
  readonly canAcknowledge: boolean;
}

export function bannerOf(announcement: Announcement, now: number): AnnouncementBannerContent {
  const published = parseTime(announcement.publishedAt);
  return {
    title: announcement.title,
    authorName: announcement.author.displayName,
    groupName: announcement.group.name,
    time: published === null ? '' : formatTimeAgo(published, now),
    excerpt: announcement.excerpt,
    requiresAcknowledgement: announcement.requiresAcknowledgement,
    canAcknowledge: announcement.viewer.canAcknowledge,
  };
}

/** Whether the announcement is gone for the reader anyway: ended, unpublished or its post deleted. */
export function isGoneAnyway(error: ApiError): boolean {
  return error.kind === 'http' && (error.status === 404 || error.code === 'announcement_ended');
}

/**
 * What screen readers hear when the reader acknowledged one that had gone meanwhile (ended,
 * unpublished or its post deleted): its banner leaves, but "acknowledged" would be untrue.
 */
export const ACKNOWLEDGE_GONE_MESSAGE = 'That announcement is no longer live.';

/** The alert for an acknowledgement (or dismissal) that failed; null once the session has ended. */
export function acknowledgeFailureDialog(announcement: Announcement, error: ApiError): { readonly title: string; readonly message: string } | null {
  if (endsSession(error)) return null;
  const title = announcement.requiresAcknowledgement ? 'The announcement wasn’t acknowledged' : 'The announcement wasn’t dismissed';
  if (error.kind === 'http' && error.code === 'forbidden') return { title, message: 'You can’t acknowledge your own announcement.' };
  return failureDialog(title, error);
}

// Publishing

/**
 * Whether to offer "Make an announcement…" on `post`: it's the reader's own, in the company group,
 * and the server says they may publish (`viewerCanPublish`, so the role rule stays on the server).
 */
export function mayPublishAnnouncement(post: Pick<Post, 'author' | 'group'>, userId: string | null, snapshot: AnnouncementsSnapshot): boolean {
  return (
    userId !== null &&
    post.author.id === userId &&
    snapshot.pending?.viewerCanPublish === true &&
    snapshot.companyGroupId !== null &&
    post.group.id === snapshot.companyGroupId
  );
}

/**
 * Whether Me offers the list of every announcement: to readers the server lets publish (the
 * organisation's owners and admins), who may also see every report and unpublish. The app has no
 * admin area, so this is how they reach reports after leaving them.
 */
export function mayListAnnouncements(snapshot: AnnouncementsSnapshot): boolean {
  return snapshot.pending?.viewerCanPublish === true;
}

export const PUBLISH_FIELDS = ['title'] as const;
export type PublishField = (typeof PUBLISH_FIELDS)[number];

export interface PublishDraft {
  readonly title: string;
  readonly requiresAcknowledgement: boolean;
}

/** Acknowledging is asked for by default. */
export const NEW_ANNOUNCEMENT_DRAFT: PublishDraft = { title: '', requiresAcknowledgement: true };

export function validatePublish(draft: PublishDraft): FieldErrors<PublishField> {
  const title = announcementTitleError(draft.title);
  return title === null ? {} : { title };
}

export function publishRequest(postId: string, draft: PublishDraft): PublishAnnouncementRequest {
  return { postId, title: draft.title.trim(), requiresAcknowledgement: draft.requiresAcknowledgement };
}

/** Under "Ask everyone to acknowledge": what each choice means for readers. */
export function acknowledgementChoiceDescription(requiresAcknowledgement: boolean): string {
  return requiresAcknowledgement
    ? 'Everyone sees “Acknowledge”, and you can see who has and who hasn’t.'
    : 'Everyone sees “Dismiss” instead, and you can see who has dismissed it.';
}

function publishErrorMessage(error: ApiError): ErrorMessage {
  if (error.kind === 'http') {
    const { maxLive, publishesPerHour } = ANNOUNCEMENT_LIMITS;
    switch (error.code) {
      case 'announcement_exists':
        return { title: 'This post is already an announcement', detail: 'To publish it again, unpublish the current one first.' };
      case 'announcement_limit':
        return { title: `There are already ${maxLive} live announcements`, detail: 'End one before publishing another.' };
      case 'rate_limited':
        return { title: `You can publish ${publishesPerHour} announcements an hour`, detail: retryAfterText(error.retryAfterSeconds) };
      case 'forbidden':
        return {
          title: 'You can’t make this post an announcement',
          detail: 'Only your organisation’s owners and admins can make announcements, from their own posts in the company group.',
        };
      case 'not_found':
        return { title: 'This post isn’t available any more', detail: 'It may have been deleted.' };
      default:
        break;
    }
  }
  return apiErrorMessage(error);
}

/** The server's title errors on the field; every other refusal as one alert, in the web's words. */
export function publishFailure(error: ApiError): FormFailure<PublishField> {
  return formFailure(error, PUBLISH_FIELDS, publishErrorMessage);
}

// The report and the list

/** "12 of 40 acknowledged", or "dismissed" for one that doesn't ask to be acknowledged. */
export function reportSummary(announcement: Pick<Announcement, 'requiresAcknowledgement'>, report: AnnouncementReport): string {
  const { verb } = acknowledgementWords(announcement);
  return `${report.acknowledged.toLocaleString('en-GB')} of ${report.audience.toLocaleString('en-GB')} ${verb}`;
}

/** The report's Meter: "Acknowledged" (or "Dismissed"), and "12 of 40" in words for screen readers too. */
export function reportMeter(
  announcement: Pick<Announcement, 'requiresAcknowledgement'>,
  report: AnnouncementReport,
): { label: string; value: number; maxValue: number; valueLabel: string } {
  return {
    label: acknowledgementWords(announcement).done,
    value: report.acknowledged,
    // Nobody in its audience yet: an empty bar.
    maxValue: Math.max(report.audience, 1),
    valueLabel: `${report.acknowledged.toLocaleString('en-GB')} of ${report.audience.toLocaleString('en-GB')}`,
  };
}

const people = (count: number) => (count === 1 ? '1 person' : `${count.toLocaleString('en-GB')} people`);

/** The segments for who has and who hasn't, with their counts. */
export function reportSegments(
  announcement: Pick<Announcement, 'requiresAcknowledgement'>,
  report: AnnouncementReport,
): { value: AcknowledgementStatus; label: string; accessibilityLabel: string }[] {
  const { done } = acknowledgementWords(announcement);
  const waiting = Math.max(0, report.audience - report.acknowledged);
  return [
    { value: 'acknowledged', label: `${done} (${report.acknowledged.toLocaleString('en-GB')})`, accessibilityLabel: `${done}, ${people(report.acknowledged)}` },
    { value: 'pending', label: `Not yet (${waiting.toLocaleString('en-GB')})`, accessibilityLabel: `Not yet, ${people(waiting)}` },
  ];
}

/** What an empty list of who has, or who hasn't, says. */
export function reportEmptyState(
  announcement: Pick<Announcement, 'requiresAcknowledgement'>,
  report: AnnouncementReport,
  status: AcknowledgementStatus,
): { readonly title: string; readonly description: string } {
  const { verb } = acknowledgementWords(announcement);
  if (status === 'acknowledged') return { title: `Nobody has ${verb} it yet`, description: `People who have ${verb} it appear here, newest first.` };
  if (report.audience === 0) return { title: 'Nobody else is in its audience yet', description: 'Its audience is everyone in the company group but its author.' };
  return { title: `Everyone has ${verb} it`, description: `People who haven’t ${verb} it yet appear here, by name.` };
}

export type AnnouncementDestination =
  | { readonly pathname: '/announcements/[id]'; readonly params: { readonly id: string } }
  | { readonly pathname: '/posts/[id]'; readonly params: { readonly id: string } };

/** Its report for those who may see it; its post for everyone else. */
export function announcementDestination(announcement: Announcement): AnnouncementDestination {
  return announcement.viewer.canSeeReport
    ? { pathname: '/announcements/[id]', params: { id: announcement.id } }
    : { pathname: '/posts/[id]', params: { id: announcement.postId } };
}

/** "Maya Lindqvist · Everyone · 2 hours ago". */
export function announcementMeta(announcement: Announcement, now: number): string {
  const published = parseTime(announcement.publishedAt);
  return [announcement.author.displayName, announcement.group.name, published === null ? null : formatTimeAgo(published, now)]
    .filter((part): part is string => part !== null && part !== '')
    .join(' · ');
}

/** What the report says when an announcement isn't there any more. */
export const ANNOUNCEMENT_GONE = 'It may have been unpublished, or its post deleted.';

/** The alert for ending or unpublishing that failed; null once the session has ended. */
export function actionFailureDialog(title: string, error: ApiError): { readonly title: string; readonly message: string } | null {
  if (endsSession(error)) return null;
  if (error.kind === 'http' && error.status === 404) return { title, message: ANNOUNCEMENT_GONE };
  return failureDialog(title, error);
}
