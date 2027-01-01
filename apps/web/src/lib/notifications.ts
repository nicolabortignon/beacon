import type {MarkNotificationsReadRequest, Notification, NotificationsPage} from '@beacon/core';
import {
  type InfiniteData,
  infiniteQueryOptions,
  type QueryClient,
  queryOptions
} from '@tanstack/react-query';
import {api, contractData} from './api';

/** Notifications asked for at a time. */
export const NOTIFICATIONS_PAGE_SIZE = 20;

/** How often the unread counts are checked while the page is visible. */
export const UNREAD_COUNTS_REFRESH_MS = 60_000;

/**
 * Beacon's notifications API (Alnilam, v0.0.14), typed from the server's OpenAPI contract
 * (@beacon/api). Writes carry the CSRF header (see lib/api.ts). Marking read answers with the
 * caller's unread counts.
 */
export const notificationsApi = {
  /** The caller's notifications, newest first. */
  list: (
    {cursor, limit = NOTIFICATIONS_PAGE_SIZE}: {cursor?: string | null; limit?: number},
    signal?: AbortSignal
  ) =>
    contractData(
      api.GET('/api/v1/me/notifications', {
        params: {query: {cursor: cursor || undefined, limit}},
        signal
      })
    ),
  /** Unread notifications (up to 100, which stands for "99+") and chats. */
  unreadCounts: (signal?: AbortSignal) =>
    contractData(api.GET('/api/v1/me/unread-counts', {signal})),
  markRead: (id: string) =>
    contractData(api.POST('/api/v1/me/notifications/{id}/read', {params: {path: {id}}})),
  /** All unread notifications, or with `upTo` only those up to and including that one. */
  markAllRead: (body: MarkNotificationsReadRequest) =>
    contractData(api.POST('/api/v1/me/notifications/read', {body}))
};

/**
 * Query keys. Everything about notifications sits under `all`, so one invalidation brings the
 * list and the badges up to date. When the realtime stream (Aldebaran) arrives, its
 * `notification.created` event only needs
 * `queryClient.invalidateQueries({queryKey: notificationKeys.all})`.
 */
export const notificationKeys = {
  all: ['notifications'] as const,
  list: () => ['notifications', 'list'] as const,
  unreadCounts: () => ['notifications', 'unread-counts'] as const
};

/** The list as cached: pages newest first, each newest first. */
export type NotificationsData = InfiniteData<NotificationsPage, string | null>;

export const notificationsQuery = infiniteQueryOptions({
  queryKey: notificationKeys.list(),
  queryFn: ({pageParam, signal}) => notificationsApi.list({cursor: pageParam}, signal),
  initialPageParam: null as string | null,
  getNextPageParam: page => page.nextCursor
});

/**
 * The badges' counts. Checked every minute while the page is visible (TanStack Query pauses the
 * interval in background tabs) and again whenever the window regains focus; marking read writes
 * the counts the server answers with.
 */
export const unreadCountsQuery = queryOptions({
  queryKey: notificationKeys.unreadCounts(),
  queryFn: ({signal}) => notificationsApi.unreadCounts(signal),
  refetchInterval: UNREAD_COUNTS_REFRESH_MS
});

/**
 * Sets `readAt` (null: unread again) on the cached notifications `pick` chooses, on every page
 * loaded. Returns the IDs of those it changed; the cache is left alone when there are none.
 */
export function writeReadAt(
  queryClient: QueryClient,
  pick: (notification: Notification) => boolean,
  readAt: string | null
): string[] {
  const data = queryClient.getQueryData<NotificationsData>(notificationKeys.list());
  const changes = (notification: Notification) =>
    notification.readAt !== readAt && pick(notification);
  const changed = (data?.pages ?? []).flatMap(page =>
    page.items.filter(changes).map(notification => notification.id)
  );
  if (!data || changed.length === 0) return changed;
  queryClient.setQueryData<NotificationsData>(notificationKeys.list(), {
    ...data,
    pages: data.pages.map(page => ({
      ...page,
      items: page.items.map(notification =>
        changes(notification) ? {...notification, readAt} : notification
      )
    }))
  });
  return changed;
}
