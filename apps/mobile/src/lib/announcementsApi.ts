// Typed calls for company announcements (Altair), compiled against the server's OpenAPI contract as
// generated into @beacon/api (./contract.ts). Every answer is parsed before screens see it: a
// malformed answer becomes an `invalid-response` error instead of a crash while rendering.

import type {
  AcknowledgementEntry,
  AcknowledgementStatus,
  AcknowledgementsPage,
  Announcement,
  AnnouncementPage,
  AnnouncementReport,
  AnnouncementViewer,
  PendingAnnouncements,
} from '@beacon/core';
import { parseUserSummary } from './accountsApi';
import { isRecord, type ApiClient, type ApiResult } from './api';
import { contractPath, type RequestJson } from './contract';
import { parseGroupRef } from './groupsApi';
import { nullableText, parseList, wholeNumber } from './parsing';

/** Announcements, and people in an acknowledgement list, asked for at a time (the server's default). */
export const ANNOUNCEMENTS_PAGE_SIZE = 20;

export interface AnnouncementsQuery {
  /** Null for the first page. */
  readonly cursor?: string | null;
  readonly limit?: number;
}

/** `GET /announcements/pending`: the reader's pending announcements (at most 3), newest published first. */
export function getPendingAnnouncements(api: ApiClient, signal?: AbortSignal): Promise<ApiResult<PendingAnnouncements>> {
  return api.request('GET', contractPath('/announcements/pending'), { signal, parse: parsePending });
}

/** `GET /announcements`: live and ended announcements the reader can read, newest published first. */
export function listAnnouncements(api: ApiClient, query: AnnouncementsQuery, signal?: AbortSignal): Promise<ApiResult<AnnouncementPage>> {
  return api.request('GET', contractPath('/announcements'), {
    query: { cursor: query.cursor, limit: query.limit ?? ANNOUNCEMENTS_PAGE_SIZE },
    signal,
    parse: parseAnnouncementPage,
  });
}

/** `GET /announcements/{id}`: with its report, for its author and the organisation's owners and admins. */
export function getAnnouncement(api: ApiClient, id: string, signal?: AbortSignal): Promise<ApiResult<Announcement>> {
  return api.request('GET', contractPath('/announcements/{id}', { id }), { signal, parse: parseAnnouncement });
}

/** `POST /announcements`: makes one of the reader's posts in the company group an announcement. */
export function publishAnnouncement(api: ApiClient, body: RequestJson<'/announcements', 'post'>): Promise<ApiResult<Announcement>> {
  return api.request('POST', contractPath('/announcements'), { body, parse: parseAnnouncement });
}

/**
 * `POST /announcements/{id}/acknowledge`: acknowledges it, or dismisses it when it doesn't ask to be
 * acknowledged. Gives up after the client's time limit, as every request does.
 */
export function acknowledgeAnnouncement(api: ApiClient, id: string): Promise<ApiResult<Announcement>> {
  return api.request('POST', contractPath('/announcements/{id}/acknowledge', { id }), { parse: parseAnnouncement });
}

/** `POST /announcements/{id}/end`: unpins it for everyone; it stays, with its report. */
export function endAnnouncement(api: ApiClient, id: string): Promise<ApiResult<Announcement>> {
  return api.request('POST', contractPath('/announcements/{id}/end', { id }), { parse: parseAnnouncement });
}

/** `DELETE /announcements/{id}`: takes it back; its post is an ordinary post again. */
export function unpublishAnnouncement(api: ApiClient, id: string): Promise<ApiResult<void>> {
  return api.request('DELETE', contractPath('/announcements/{id}', { id }));
}

/** `GET /announcements/{id}/acknowledgements`: who has (newest first) or who hasn't (by name), with the list's total. */
export function listAcknowledgements(
  api: ApiClient,
  id: string,
  status: AcknowledgementStatus,
  query: AnnouncementsQuery,
  signal?: AbortSignal,
): Promise<ApiResult<AcknowledgementsPage>> {
  return api.request('GET', contractPath('/announcements/{id}/acknowledgements', { id }), {
    query: { status, cursor: query.cursor, limit: query.limit ?? ANNOUNCEMENTS_PAGE_SIZE },
    signal,
    parse: parseAcknowledgementsPage,
  });
}

// Parsing

function parseViewer(data: unknown): AnnouncementViewer | undefined {
  if (!isRecord(data)) return undefined;
  const acknowledgedAt = nullableText(data.acknowledgedAt);
  const { canAcknowledge, canEnd, canUnpublish, canSeeReport } = data;
  if (
    acknowledgedAt === undefined ||
    typeof canAcknowledge !== 'boolean' ||
    typeof canEnd !== 'boolean' ||
    typeof canUnpublish !== 'boolean' ||
    typeof canSeeReport !== 'boolean'
  ) {
    return undefined;
  }
  return { acknowledgedAt, canAcknowledge, canEnd, canUnpublish, canSeeReport };
}

/** Null when there's none; undefined when it's malformed. */
function parseReport(data: unknown): AnnouncementReport | null | undefined {
  if (data === null || data === undefined) return null;
  if (!isRecord(data)) return undefined;
  const audience = wholeNumber(data.audience);
  const acknowledged = wholeNumber(data.acknowledged);
  return audience === undefined || acknowledged === undefined ? undefined : { audience, acknowledged };
}

/** An announcement, or undefined when it lacks something the banners or the report show. */
export function parseAnnouncement(data: unknown): Announcement | undefined {
  if (!isRecord(data)) return undefined;
  const { id, postId, title, publishedAt, requiresAcknowledgement } = data;
  if (typeof id !== 'string' || typeof postId !== 'string' || typeof title !== 'string' || typeof publishedAt !== 'string') return undefined;
  const group = parseGroupRef(data.group);
  const author = parseUserSummary(data.author);
  const endedAt = nullableText(data.endedAt);
  const report = parseReport(data.report);
  const viewer = parseViewer(data.viewer);
  if (group === undefined || author === undefined || endedAt === undefined || report === undefined || viewer === undefined) return undefined;
  return {
    id,
    postId,
    group,
    author,
    title,
    excerpt: typeof data.excerpt === 'string' ? data.excerpt : '',
    // Acknowledging is the default, as on the server.
    requiresAcknowledgement: requiresAcknowledgement !== false,
    publishedAt,
    endedAt,
    report,
    viewer,
  };
}

/** Malformed announcements are dropped, so one bad record doesn't hide the rest. */
function parsePending(data: unknown): PendingAnnouncements | undefined {
  if (!isRecord(data)) return undefined;
  const items = parseList(data.items, parseAnnouncement);
  return items === undefined ? undefined : { items, viewerCanPublish: data.viewerCanPublish === true };
}

function parseAnnouncementPage(data: unknown): AnnouncementPage | undefined {
  if (!isRecord(data)) return undefined;
  const items = parseList(data.items, parseAnnouncement);
  const nextCursor = nullableText(data.nextCursor);
  if (items === undefined || nextCursor === undefined) return undefined;
  return { items, nextCursor, viewerCanPublish: data.viewerCanPublish === true };
}

function parseAcknowledgement(data: unknown): AcknowledgementEntry | undefined {
  if (!isRecord(data)) return undefined;
  const user = parseUserSummary(data.user);
  const acknowledgedAt = nullableText(data.acknowledgedAt);
  return user === undefined || acknowledgedAt === undefined ? undefined : { user, acknowledgedAt };
}

function parseAcknowledgementsPage(data: unknown): AcknowledgementsPage | undefined {
  if (!isRecord(data)) return undefined;
  const items = parseList(data.items, parseAcknowledgement);
  const nextCursor = nullableText(data.nextCursor);
  if (items === undefined || nextCursor === undefined) return undefined;
  return { items, nextCursor, total: Math.max(wholeNumber(data.total) ?? 0, items.length) };
}
