import type {PendingAnnouncements} from '@beacon/core';
import {describe, expect, it, vi} from 'vitest';
import {announcementFixture} from '../test/announcementFixtures';
import {design, groupRefOf} from '../test/fixtures';
import {createQueryClient} from './queryClient';
import {
  announcementHref,
  announcementKeys,
  announcementsApi,
  bannerOf,
  dropPending,
  titleError
} from './announcements';

describe('titleError', () => {
  it('accepts one line of 1 to 120 characters, counted after trimming', () => {
    expect(titleError('Office move')).toBeNull();
    expect(titleError(`  ${'a'.repeat(120)}  `)).toBeNull();
    // Characters, not UTF-16 units: each emoji here is one character, as the server counts.
    expect(titleError('🎉'.repeat(120))).toBeNull();
  });

  it('asks for a title when there is nothing to show', () => {
    expect(titleError('')).toBe('Enter a title.');
    expect(titleError('   ')).toBe('Enter a title.');
    // Joiners alone draw nothing.
    expect(titleError('\u200d\u200c')).toBe('Enter a title.');
  });

  it('refuses titles over 120 characters', () => {
    expect(titleError('a'.repeat(121))).toBe('Use 120 characters or fewer.');
  });

  it('refuses control and invisible formatting characters, as the server does', () => {
    expect(titleError('Office\nmove')).toBe('Remove line breaks and other control characters.');
    expect(titleError('Office\u200bmove')).toBe('Remove invisible formatting characters.');
    expect(titleError('\u202eevom eciffO')).toBe('Remove invisible formatting characters.');
  });
});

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
