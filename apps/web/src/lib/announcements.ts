import {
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
 * How often the pinned announcements are checked while the page is visible and the realtime stream
 * isn't live. While it is, its `announcement.*` events refresh them (live/routing.ts, following
 * `announcementKeys`), and this slows to a fallback.
 */
export const PENDING_ANNOUNCEMENTS_REFRESH_MS = 60_000;

/** How long an acknowledgement may take before it counts as failed, so no banner waits forever. */
export const ACKNOWLEDGE_TIMEOUT_MS = 15_000;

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
  /**
   * Acknowledges it, or dismisses it when it doesn't ask to be acknowledged. Gives up (rejecting,
   * as an unreachable server does) after `timeoutMs`.
   */
  acknowledge: async (id: string, {timeoutMs = ACKNOWLEDGE_TIMEOUT_MS} = {}) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await contractData(
        api.POST('/api/v1/announcements/{id}/acknowledge', {
          params: {path: {id}},
          signal: controller.signal
        })
      );
    } finally {
      clearTimeout(timer);
    }
  },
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
 * The acknowledging mutation's key. While one is on its way, the pending list is left alone: its
 * banner stays, showing progress, until the server answers, and the mutation checks the list again
 * when it settles.
 */
export const ACKNOWLEDGE_MUTATION_KEY = ['announcements', 'acknowledge'] as const;

/**
 * Query keys. Everything about announcements sits under `all`. The realtime stream's events only
 * need invalidations (live/routing.ts does them):
 * - `announcement.published`: `pending()` and `list()`;
 * - `announcement.ended`: `all` (it leaves the pending list, and its report stops changing);
 * - `announcement.acknowledged` (from the reader's other devices): `pending()`.
 *
 * `latest()` sits under `list()`, so whatever refreshes the list (publishing, un-publishing, the
 * stream) refreshes the feeds' side column too.
 */
export const announcementKeys = {
  all: ['announcements'] as const,
  pending: () => ['announcements', 'pending'] as const,
  list: () => ['announcements', 'list'] as const,
  latest: () => ['announcements', 'list', 'latest'] as const,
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

/** How many of the latest announcements the feeds' side column asks for: it shows up to 3. */
export const LATEST_ANNOUNCEMENTS_LIMIT = 6;

/**
 * The newest announcements the reader can see, live or ended, for the side column beside the
 * feeds (home/FeedAside.tsx). It leaves out those pinned for the reader, which is why it asks for
 * twice what it shows: at most 3 are pending at once.
 */
export const latestAnnouncementsQuery = queryOptions({
  queryKey: announcementKeys.latest(),
  queryFn: ({signal}) => announcementsApi.list({limit: LATEST_ANNOUNCEMENTS_LIMIT}, signal)
});

export function announcementQuery(id: string) {
  return queryOptions({
    queryKey: announcementKeys.detail(id),
    queryFn: ({signal}) => announcementsApi.get(id, signal)
  });
}

/** The address of an announcement's report. */
export function announcementHref(id: string): `/announcements/${string}` {
  return `/announcements/${encodeURIComponent(id)}`;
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

/**
 * Stores an announcement the server just returned: its own query, and its row in the list of
 * announcements and in the latest ones.
 */
export function storeAnnouncement(queryClient: QueryClient, announcement: Announcement): void {
  queryClient.setQueryData(announcementKeys.detail(announcement.id), announcement);
  const replace = (page: AnnouncementPage): AnnouncementPage => ({
    ...page,
    items: page.items.map(item => (item.id === announcement.id ? announcement : item))
  });
  const list = queryClient.getQueryData<AnnouncementsData>(announcementKeys.list());
  if (list) {
    queryClient.setQueryData<AnnouncementsData>(announcementKeys.list(), {
      ...list,
      pages: list.pages.map(replace)
    });
  }
  const latest = queryClient.getQueryData<AnnouncementPage>(announcementKeys.latest());
  if (latest) queryClient.setQueryData(announcementKeys.latest(), replace(latest));
}
