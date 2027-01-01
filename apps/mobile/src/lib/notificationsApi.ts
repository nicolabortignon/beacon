// Typed calls for notifications (Alnilam), compiled against the server's OpenAPI contract as
// generated into @beacon/api (./contract.ts). Every answer is parsed before screens see it: a
// malformed answer becomes an `invalid-response` error instead of a crash while rendering. Marking
// read answers with the person's unread counts, so the tab badge updates without another request.

import { NOTIFICATION_KINDS, type Notification, type NotificationKind, type NotificationsPage, type UnreadCounts } from '@beacon/core';
import { parseUserSummary } from './accountsApi';
import { isRecord, type ApiClient, type ApiResult } from './api';
import { contractPath, type QueryParams, type RequestJson, type ResponseJson } from './contract';
import { parseGroupRef } from './groupsApi';
import { nullableText, parseList, wholeNumber } from './parsing';

/** Notifications asked for at a time (the server's default; it allows up to 50). */
export const NOTIFICATIONS_PAGE_SIZE = 20;

type ListQuery = QueryParams<'/me/notifications', 'get'>;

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
): Promise<ApiResult<ResponseJson<'/me/notifications', 'get'>>> {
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

const KINDS: ReadonlySet<string> = new Set(NOTIFICATION_KINDS);

function parseKind(value: unknown): NotificationKind | undefined {
  return typeof value === 'string' && KINDS.has(value) ? (value as NotificationKind) : undefined;
}

/**
 * A notification. A kind from a newer server is dropped, because the app has no words for it; so is
 * one without who did it, where, or the post it leads to.
 */
export function parseNotification(data: unknown): Notification | undefined {
  if (!isRecord(data) || typeof data.id !== 'string' || typeof data.postId !== 'string' || typeof data.createdAt !== 'string') return undefined;
  const kind = parseKind(data.kind);
  const actor = parseUserSummary(data.actor);
  const group = parseGroupRef(data.group);
  const commentId = nullableText(data.commentId);
  const commentParentId = nullableText(data.commentParentId);
  const excerpt = nullableText(data.excerpt);
  const readAt = nullableText(data.readAt);
  if (
    kind === undefined ||
    actor === undefined ||
    group === undefined ||
    commentId === undefined ||
    commentParentId === undefined ||
    excerpt === undefined ||
    readAt === undefined
  ) {
    return undefined;
  }
  return { id: data.id, kind, actor, group, postId: data.postId, commentId, commentParentId, excerpt, createdAt: data.createdAt, readAt };
}

/** A page: malformed notifications are dropped, so one bad record doesn't hide the rest. */
function parseNotificationsPage(data: unknown): NotificationsPage | undefined {
  if (!isRecord(data)) return undefined;
  const items = parseList(data.items, parseNotification);
  const nextCursor = nullableText(data.nextCursor);
  return items === undefined || nextCursor === undefined ? undefined : { items, nextCursor };
}

/** The counts; a missing chat count is 0 (chat isn't there yet). */
export function parseUnreadCounts(data: unknown): UnreadCounts | undefined {
  if (!isRecord(data)) return undefined;
  const notifications = wholeNumber(data.notifications);
  const chat = data.chat === undefined ? 0 : wholeNumber(data.chat);
  return notifications === undefined || chat === undefined ? undefined : { notifications, chat };
}
