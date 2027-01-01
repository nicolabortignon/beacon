import {
  ANNOUNCEMENT_LIMITS,
  type AcknowledgementStatus,
  type Announcement,
  type AnnouncementPage,
  type PendingAnnouncements,
  type PublishAnnouncementRequest
} from '@beacon/core';
import {
  type InfiniteData,
  infiniteQueryOptions,
  type QueryClient,
  queryOptions
} from '@tanstack/react-query';
import type {Announcement as BannerAnnouncement} from '../ui/AnnouncementBanner';
import {api, contractData} from './api';
import {postHref} from './links';

/** Announcements, and people in an acknowledgement list, asked for at a time. */
export const ANNOUNCEMENTS_PAGE_SIZE = 20;

/**
 * How often the pinned announcements are checked while the page is visible, until the realtime
 * stream's `announcement.*` events refresh them (see `announcementKeys`).
 */
export const PENDING_ANNOUNCEMENTS_REFRESH_MS = 60_000;

/**
 * Beacon's announcements API (Altair, v0.0.13), typed from the server's OpenAPI contract
 * (@beacon/api). Writes carry the CSRF header (see lib/api.ts).
 */
export const announcementsApi = {
  /** The caller's pending announcements (at most 3), newest published first. */
  pending: (signal?: AbortSignal) =>
    contractData(api.GET('/api/v1/announcements/pending', {signal})),
  /** Live and ended announcements the caller can read, newest published first. */
  list: (
    {cursor, limit = ANNOUNCEMENTS_PAGE_SIZE}: {cursor?: string | null; limit?: number},
    signal?: AbortSignal
  ) =>
    contractData(
      api.GET('/api/v1/announcements', {
        params: {query: {cursor: cursor || undefined, limit}},
        signal
      })
    ),
  get: (id: string, signal?: AbortSignal) =>
    contractData(api.GET('/api/v1/announcements/{id}', {params: {path: {id}}, signal})),
  publish: (body: PublishAnnouncementRequest) =>
    contractData(api.POST('/api/v1/announcements', {body})),
  /** Acknowledges it, or dismisses it when it doesn't ask to be acknowledged. */
  acknowledge: (id: string) =>
    contractData(api.POST('/api/v1/announcements/{id}/acknowledge', {params: {path: {id}}})),
  /** Unpins it for everyone; it stays, with its report. */
  end: (id: string) =>
    contractData(api.POST('/api/v1/announcements/{id}/end', {params: {path: {id}}})),
  /** Takes it back: its post is an ordinary post again. */
  unpublish: (id: string) =>
    contractData(api.DELETE('/api/v1/announcements/{id}', {params: {path: {id}}})),
  /** Who has acknowledged it (newest first), or who hasn't (by name). */
  acknowledgements: (
    id: string,
    status: AcknowledgementStatus,
    {cursor, limit = ANNOUNCEMENTS_PAGE_SIZE}: {cursor?: string | null; limit?: number},
    signal?: AbortSignal
  ) =>
    contractData(
      api.GET('/api/v1/announcements/{id}/acknowledgements', {
        params: {path: {id}, query: {status, cursor: cursor || undefined, limit}},
        signal
      })
    )
};

/**
 * Query keys. Everything about announcements sits under `all`. When the realtime stream
 * (Aldebaran) is wired in, its events only need invalidations:
 * - `announcement.published`: `pending()` and `list()`;
 * - `announcement.ended`: `all` (it leaves the pending list, and its report stops changing);
 * - `announcement.acknowledged` (from the reader's other devices): `pending()`.
 */
export const announcementKeys = {
  all: ['announcements'] as const,
  pending: () => ['announcements', 'pending'] as const,
  list: () => ['announcements', 'list'] as const,
  detail: (id: string) => ['announcements', 'detail', id] as const,
  acknowledgements: (id: string, status: AcknowledgementStatus) =>
    ['announcements', 'detail', id, 'acknowledgements', status] as const
};

/**
 * The announcements pinned for the reader, and whether they may publish. Checked every minute
 * while the page is visible (TanStack Query pauses the interval in background tabs) and again
 * whenever the window regains focus.
 */
export const pendingAnnouncementsQuery = queryOptions({
  queryKey: announcementKeys.pending(),
  queryFn: ({signal}) => announcementsApi.pending(signal),
  refetchInterval: PENDING_ANNOUNCEMENTS_REFRESH_MS
});

export type AnnouncementsData = InfiniteData<AnnouncementPage, string | null>;

export const announcementsQuery = infiniteQueryOptions({
  queryKey: announcementKeys.list(),
  queryFn: ({pageParam, signal}) => announcementsApi.list({cursor: pageParam}, signal),
  initialPageParam: null as string | null,
  getNextPageParam: page => page.nextCursor
});

export function announcementQuery(id: string) {
  return queryOptions({
    queryKey: announcementKeys.detail(id),
    queryFn: ({signal}) => announcementsApi.get(id, signal)
  });
}

/**
 * The address of an announcement's report. Typed as its route's path, which links accept, until
 * the app frame's `RouterConfig` (app/AppShell.tsx, Aston's) lists `/announcements/${string}` as
 * it does `/posts/${string}`.
 */
export function announcementHref(id: string): '/announcements/$id' {
  return `/announcements/${encodeURIComponent(id)}` as '/announcements/$id';
}

/** An announcement as Aston's banner shows it. */
export function bannerOf(announcement: Announcement): BannerAnnouncement {
  return {
    id: announcement.id,
    title: announcement.title,
    authorName: announcement.author.displayName,
    groupName: announcement.group.name,
    publishedAt: announcement.publishedAt,
    excerpt: announcement.excerpt,
    href: postHref(announcement.postId),
    requiresAcknowledgement: announcement.requiresAcknowledgement,
    canAcknowledge: announcement.viewer.canAcknowledge
  };
}

// The server's rules for one-line names (crates/server/src/validate.rs, `required_line`).

/** Zero-width space, direction marks, embeddings, overrides and isolates, byte order mark. */
const INVISIBLE_FORMATTING = /[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u;
/** The zero-width non-joiner and joiner, which draw nothing by themselves. */
const JOINERS_AND_SPACES = /^[\u200c\u200d\s]*$/u;
const CONTROL = /\p{Cc}/u;

/** What's wrong with an announcement's title, or null: one line of 1 to 120 characters. */
export function titleError(value: string): string | null {
  if (INVISIBLE_FORMATTING.test(value)) return 'Remove invisible formatting characters.';
  const title = value.trim();
  if (CONTROL.test(title)) return 'Remove line breaks and other control characters.';
  if (JOINERS_AND_SPACES.test(title)) return 'Enter a title.';
  if ([...title].length > ANNOUNCEMENT_LIMITS.titleMaxLength) {
    return `Use ${ANNOUNCEMENT_LIMITS.titleMaxLength} characters or fewer.`;
  }
  return null;
}

/** Removes announcement `id` from the cached pending list, returning it if it was there. */
export function dropPending(queryClient: QueryClient, id: string): Announcement | undefined {
  const data = queryClient.getQueryData<PendingAnnouncements>(announcementKeys.pending());
  const dropped = data?.items.find(item => item.id === id);
  if (!data || !dropped) return undefined;
  queryClient.setQueryData<PendingAnnouncements>(announcementKeys.pending(), {
    ...data,
    items: data.items.filter(item => item.id !== id)
  });
  return dropped;
}

/** Puts `announcement` back in the cached pending list, newest published first. */
export function restorePending(queryClient: QueryClient, announcement: Announcement): void {
  const data = queryClient.getQueryData<PendingAnnouncements>(announcementKeys.pending());
  if (!data || data.items.some(item => item.id === announcement.id)) return;
  const items = [...data.items, announcement].sort(
    (a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt) || (a.id < b.id ? 1 : -1)
  );
  queryClient.setQueryData<PendingAnnouncements>(announcementKeys.pending(), {...data, items});
}

/**
 * Stores an announcement the server just returned: its own query, and its row in the list of
 * announcements.
 */
export function storeAnnouncement(queryClient: QueryClient, announcement: Announcement): void {
  queryClient.setQueryData(announcementKeys.detail(announcement.id), announcement);
  const list = queryClient.getQueryData<AnnouncementsData>(announcementKeys.list());
  if (!list) return;
  queryClient.setQueryData<AnnouncementsData>(announcementKeys.list(), {
    ...list,
    pages: list.pages.map(page => ({
      ...page,
      items: page.items.map(item => (item.id === announcement.id ? announcement : item))
    }))
  });
}
