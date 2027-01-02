import type {AnnouncementPage, PendingAnnouncements} from '@beacon/core';
import {describe, expect, it, vi} from 'vitest';
import {announcementFixture} from '../test/announcementFixtures';
import {design, groupRefOf} from '../test/fixtures';
import {json, mockApi} from '../test/mockApi';
import {createQueryClient} from './queryClient';
import {
  announcementHref,
  announcementKeys,
  announcementsApi,
  bannerOf,
  dropPending,
  latestAnnouncementsQuery,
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

describe('the latest announcements', () => {
  const page = (items: AnnouncementPage['items']): AnnouncementPage => ({
    items,
    nextCursor: null,
    viewerCanPublish: false
  });

  it('asks for the six newest the reader can see', async () => {
    const api = mockApi({
      routes: {'GET /api/v1/announcements': () => json(page([announcementFixture(2)]))}
    });
    const queryClient = createQueryClient({maxRetries: 0});

    const latest = await queryClient.fetchQuery(latestAnnouncementsQuery);

    expect(latest.items.map(item => item.id)).toEqual([announcementFixture(2).id]);
    const request = api.calls('GET /api/v1/announcements')[0];
    expect(request?.url.searchParams.get('limit')).toBe('6');
    expect(request?.url.searchParams.has('cursor')).toBe(false);
  });

  it('is refreshed by whatever refreshes the list of announcements', async () => {
    mockApi({routes: {'GET /api/v1/announcements': () => json(page([]))}});
    const queryClient = createQueryClient({maxRetries: 0});
    await queryClient.fetchQuery(latestAnnouncementsQuery);

    // Publishing, un-publishing and the realtime stream invalidate the list's key.
    await queryClient.invalidateQueries({queryKey: announcementKeys.list(), refetchType: 'none'});

    expect(queryClient.getQueryState(latestAnnouncementsQuery.queryKey)?.isInvalidated).toBe(true);
  });

  it('takes an announcement the server returned, as the list does', () => {
    const queryClient = createQueryClient({maxRetries: 0});
    const before = announcementFixture(1);
    queryClient.setQueryData(announcementKeys.latest(), page([announcementFixture(2), before]));

    const acknowledged = announcementFixture(1, {viewer: {acknowledgedAt: '2027-01-01T10:00:00Z'}});
    storeAnnouncement(queryClient, acknowledged);

    expect(
      queryClient.getQueryData<AnnouncementPage>(announcementKeys.latest())?.items
    ).toEqual([announcementFixture(2), acknowledged]);
  });
});
