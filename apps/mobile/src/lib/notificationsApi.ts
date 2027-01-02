// Typed calls for notifications (Alnilam), compiled against the server's OpenAPI contract as
// generated into @beacon/api (./contract.ts). Every answer is parsed before screens see it: a
// malformed answer becomes an `invalid-response` error instead of a crash while rendering. Marking
// read answers with the person's unread counts, so the tab badge updates without another request.

import {
  isModerationNotification,
  isNotificationKind,
  type ListedNotification,
  type NotificationModeration,
  type Page,
  type UnreadCounts,
} from '@beacon/core';
import { parseUserSummary } from './accountsApi';
import { isRecord, type ApiClient, type ApiResult } from './api';
import { contractPath, type QueryParams, type RequestJson, type ResponseJson } from './contract';
import { parseGroupRef } from './groupsApi';
import { nullableText, parseList, wholeNumber } from './parsing';

/** Notifications asked for at a time (the server's default; it allows up to 50). */
export const NOTIFICATIONS_PAGE_SIZE = 20;

type ListQuery = QueryParams<'/me/notifications', 'get'>;

/** A page as the app reads it: the notifications it can show, newest first. */
export interface ListedNotificationsPage extends Page<ListedNotification> {
  /**
   * The newest notification's ID on the page, even one too malformed to show, so "Mark all as read"
   * reaches it and the badge doesn't stay stuck. Null for an empty page.
   */
  readonly newestId: string | null;
}

export interface NotificationsQuery {
  /** Null for the first page. */
  readonly cursor?: ListQuery['cursor'] | null;
  readonly limit?: ListQuery['limit'];
}

/** `GET /me/notifications`: the person's notifications, newest first. */
export function listNotifications(
  api: ApiClient,
  query: NotificationsQuery,
  signal?: AbortSignal,
): Promise<ApiResult<ListedNotificationsPage>> {
  return api.request('GET', contractPath('/me/notifications'), {
    query: { cursor: query.cursor, limit: query.limit ?? NOTIFICATIONS_PAGE_SIZE },
    signal,
    parse: parseNotificationsPage,
  });
}

/** `GET /me/unread-counts`: unread notifications (up to 100, which stands for "99+") and chats. */
export function getUnreadCounts(api: ApiClient, signal?: AbortSignal): Promise<ApiResult<ResponseJson<'/me/unread-counts', 'get'>>> {
  return api.request('GET', contractPath('/me/unread-counts'), { signal, parse: parseUnreadCounts });
}

/** `POST /me/notifications/{id}/read`: the counts once it's read. */
export function markNotificationRead(api: ApiClient, id: string): Promise<ApiResult<ResponseJson<'/me/notifications/{id}/read', 'post'>>> {
  return api.request('POST', contractPath('/me/notifications/{id}/read', { id }), { parse: parseUnreadCounts });
}

/**
 * `POST /me/notifications/read`: with `upTo`, every notification up to and including that one (pass
 * the newest shown, so any that arrived since stay unread); without, all of them. The counts after.
 */
export function markAllNotificationsRead(
  api: ApiClient,
  body: RequestJson<'/me/notifications/read', 'post'>,
): Promise<ApiResult<ResponseJson<'/me/notifications/read', 'post'>>> {
  return api.request('POST', contractPath('/me/notifications/read'), { body, parse: parseUnreadCounts });
}

const CONTENT_KINDS: ReadonlySet<unknown> = new Set(['post', 'comment', 'message']);
const OUTCOMES: ReadonlySet<unknown> = new Set(['removed', 'dismissed']);

/** What a moderation notification is about; missing or null is null, anything else malformed (undefined). */
function parseModeration(data: unknown): NotificationModeration | null | undefined {
  if (data === null || data === undefined) return null;
  if (!isRecord(data) || !CONTENT_KINDS.has(data.contentKind) || !OUTCOMES.has(data.outcome)) return undefined;
  return {
    contentKind: data.contentKind as NotificationModeration['contentKind'],
    outcome: data.outcome as NotificationModeration['outcome'],
    contentGone: data.contentGone === true,
  };
}

/**
 * A notification. A kind the app doesn't know (from a newer server) reads as `unknown`, shown in
 * general words (see `notificationSummary`). Without a post (`group_admin_appointed`) it's about
 * the group, and opens the group. Only the moderation kinds (`report_resolved`, `content_removed`)
 * and kinds the app doesn't know may name nobody or have no group; any other kind without who did
 * it or where is dropped.
 */
export function parseNotification(data: unknown): ListedNotification | undefined {
  if (!isRecord(data) || typeof data.id !== 'string' || typeof data.createdAt !== 'string') return undefined;
  const postId = nullableText(data.postId);
  if (postId === undefined) return undefined;
  const mayNameNobody = !isNotificationKind(data.kind) || isModerationNotification({ kind: String(data.kind) });
  const actor = data.actor === null && mayNameNobody ? null : parseUserSummary(data.actor);
  const group = data.group === null && mayNameNobody ? null : parseGroupRef(data.group);
  const commentId = nullableText(data.commentId);
  const commentParentId = nullableText(data.commentParentId);
  const excerpt = nullableText(data.excerpt);
  const moderation = parseModeration(data.moderation);
  const readAt = nullableText(data.readAt);
  if (
    actor === undefined ||
    group === undefined ||
    commentId === undefined ||
    commentParentId === undefined ||
    excerpt === undefined ||
    moderation === undefined ||
    readAt === undefined
  ) {
    return undefined;
  }
  const fields = { id: data.id, actor, group, postId, commentId, commentParentId, excerpt, moderation, createdAt: data.createdAt, readAt };
  if (isNotificationKind(data.kind)) return { ...fields, kind: data.kind };
  return typeof data.kind === 'string' ? { ...fields, kind: 'unknown', rawKind: data.kind } : { ...fields, kind: 'unknown' };
}

/** A page: malformed notifications are dropped, so one bad record doesn't hide the rest. */
function parseNotificationsPage(data: unknown): ListedNotificationsPage | undefined {
  if (!isRecord(data)) return undefined;
  const items = parseList(data.items, parseNotification);
  const nextCursor = nullableText(data.nextCursor);
  if (items === undefined || nextCursor === undefined) return undefined;
  // IDs are UUIDv7s, the same length in lowercase hex, so they sort in time order as text.
  const ids = (Array.isArray(data.items) ? data.items : []).flatMap((item: unknown) => (isRecord(item) && typeof item.id === 'string' ? [item.id] : []));
  const newestId = ids.reduce<string | null>((newest, id) => (newest === null || id > newest ? id : newest), null);
  return { items, nextCursor, newestId };
}

/** The counts; a missing chat count is 0 (chat isn't there yet). */
export function parseUnreadCounts(data: unknown): UnreadCounts | undefined {
  if (!isRecord(data)) return undefined;
  const notifications = wholeNumber(data.notifications);
  const chat = data.chat === undefined ? 0 : wholeNumber(data.chat);
  return notifications === undefined || chat === undefined ? undefined : { notifications, chat };
}
