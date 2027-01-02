import type {AnnouncementPage, PendingAnnouncements} from '@beacon/core';
import {describe, expect, it, vi} from 'vitest';
import {announcementFixture} from '../test/announcementFixtures';
import {design, groupRefOf} from '../test/fixtures';
import {createQueryClient} from './queryClient';
import {
  announcementHref,
  announcementKeys,
  announcementsApi,
  type AnnouncementsData,
  bannerOf,
  dropPending,
  storeAnnouncement
} from './announcements';

describe('bannerOf', () => {
  it('maps an announcement to the banner’s props', () => {
    const announcement = announcementFixture(1, {
      requiresAcknowledgement: false,
      viewer: {canAcknowledge: false}
    });

    expect(bannerOf(announcement)).toEqual({
      id: announcement.id,
      title: announcement.title,
      authorName: announcement.author.displayName,
      groupName: announcement.group.name,
      publishedAt: announcement.publishedAt,
      excerpt: announcement.excerpt,
      href: `/posts/${announcement.postId}`,
      requiresAcknowledgement: false,
      canAcknowledge: false
    });
  });
});

describe('the pending list in the cache', () => {
  const first = announcementFixture(3);
  const second = announcementFixture(2);
  const third = announcementFixture(1, {group: groupRefOf(design)});

  function cacheWith(items: PendingAnnouncements['items']) {
    const queryClient = createQueryClient({maxRetries: 0});
    queryClient.setQueryData<PendingAnnouncements>(announcementKeys.pending(), {
      items,
      viewerCanPublish: true
    });
    return queryClient;
  }
  const ids = (queryClient: ReturnType<typeof cacheWith>) =>
    queryClient
      .getQueryData<PendingAnnouncements>(announcementKeys.pending())
      ?.items.map(item => item.id);

  it('drops one, returning it', () => {
    const queryClient = cacheWith([first, second, third]);

    expect(dropPending(queryClient, second.id)).toEqual(second);
    expect(ids(queryClient)).toEqual([first.id, third.id]);
    expect(dropPending(queryClient, second.id)).toBeUndefined();
  });
});

describe('announcementHref', () => {
  it('is the address of the announcement’s report', () => {
    expect(announcementHref(announcementFixture(1).id)).toBe(
      `/announcements/${announcementFixture(1).id}`
    );
  });
});

describe('acknowledging', () => {
  it('gives up on a server that doesn’t answer in time', async () => {
    // A server that never answers: the request ends only when it's called off.
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (request: Request) =>
          new Promise((_resolve, reject) =>
            request.signal.addEventListener('abort', () => reject(request.signal.reason))
          )
      )
    );

    await expect(
      announcementsApi.acknowledge(announcementFixture(1).id, {timeoutMs: 20})
    ).rejects.toBeDefined();
  });
});

describe('storeAnnouncement', () => {
  const page = (items: AnnouncementPage['items']): AnnouncementPage => ({
    items,
    nextCursor: null,
    viewerCanPublish: false
  });

  it('keeps an announcement the server returned, and replaces its row in the list', () => {
    const queryClient = createQueryClient({maxRetries: 0});
    queryClient.setQueryData<AnnouncementsData>(announcementKeys.list(), {
      pages: [page([announcementFixture(2), announcementFixture(1)])],
      pageParams: [null]
    });

    const acknowledged = announcementFixture(1, {viewer: {acknowledgedAt: '2027-01-01T10:00:00Z'}});
    storeAnnouncement(queryClient, acknowledged);

    expect(queryClient.getQueryData(announcementKeys.detail(acknowledged.id))).toEqual(acknowledged);
    expect(
      queryClient.getQueryData<AnnouncementsData>(announcementKeys.list())?.pages[0]?.items
    ).toEqual([announcementFixture(2), acknowledged]);
  });
});
