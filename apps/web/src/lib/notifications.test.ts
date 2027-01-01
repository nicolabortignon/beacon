import {CLIENT_HEADER} from '@beacon/core';
import {QueryClient} from '@tanstack/react-query';
import {describe, expect, it, vi} from 'vitest';
import {json} from '../test/mockApi';
import {notificationFixture, notificationsPageFixture} from '../test/notificationFixtures';
import {
  type NotificationsData,
  notificationKeys,
  notificationsApi,
  writeReadAt
} from './notifications';

/** Answers every request with `response`, and keeps the requests. */
function answerWith(response: () => Response) {
  const requests: Request[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(input instanceof Request ? input : new Request(input, init));
      return response();
    })
  );
  return requests;
}

describe('notificationsApi', () => {
  it('lists a page at a time, 20 by default, and reads the unread counts', async () => {
    const requests = answerWith(() => json({items: [], nextCursor: null}));

    await notificationsApi.list({cursor: null});
    await notificationsApi.list({cursor: 'c2', limit: 5});
    await notificationsApi.unreadCounts();

    const [first, next, counts] = requests.map(request => new URL(request.url));
    expect(first?.pathname).toBe('/api/v1/me/notifications');
    expect([...(first?.searchParams ?? [])]).toEqual([['limit', '20']]);
    expect([...(next?.searchParams ?? [])]).toEqual([
      ['cursor', 'c2'],
      ['limit', '5']
    ]);
    expect(counts?.pathname).toBe('/api/v1/me/unread-counts');
  });

  it('marks one read, or all up to the newest shown, naming the client', async () => {
    const requests = answerWith(() => json({notifications: 0, chat: 0}));

    await notificationsApi.markRead('n/1');
    await notificationsApi.markAllRead({upTo: 'n2'});

    const [one, all] = requests;
    expect(one?.method).toBe('POST');
    expect(new URL(one?.url ?? '').pathname).toBe('/api/v1/me/notifications/n%2F1/read');
    expect(one?.headers.get(CLIENT_HEADER)).toBe('web');
    expect(all?.method).toBe('POST');
    expect(new URL(all?.url ?? '').pathname).toBe('/api/v1/me/notifications/read');
    expect(await all?.json()).toEqual({upTo: 'n2'});
    expect(all?.headers.get(CLIENT_HEADER)).toBe('web');
  });
});

describe('notificationKeys', () => {
  it('keeps the list and the counts under one key, so one invalidation refreshes both', () => {
    expect(notificationKeys.list().slice(0, 1)).toEqual([...notificationKeys.all]);
    expect(notificationKeys.unreadCounts().slice(0, 1)).toEqual([...notificationKeys.all]);
  });
});

describe('writeReadAt', () => {
  it('changes the cached notifications it picks, on every page, and no others', () => {
    const queryClient = new QueryClient();
    const [a, b, c] = [notificationFixture(3), notificationFixture(2), notificationFixture(1)];
    queryClient.setQueryData<NotificationsData>(notificationKeys.list(), {
      pages: [notificationsPageFixture([a!, b!], 'c2'), notificationsPageFixture([c!])],
      pageParams: [null, 'c2']
    });

    const changed = writeReadAt(queryClient, n => n.id !== b!.id, '2027-01-01T10:00:00Z');

    const data = queryClient.getQueryData<NotificationsData>(notificationKeys.list());
    const readAt = data?.pages.flatMap(page => page.items.map(n => n.readAt));
    expect(readAt).toEqual(['2027-01-01T10:00:00Z', null, '2027-01-01T10:00:00Z']);
    expect(changed).toEqual([a!.id, c!.id]);
  });

  it('does nothing before the list has loaded', () => {
    const queryClient = new QueryClient();

    expect(writeReadAt(queryClient, () => true, null)).toEqual([]);
    expect(queryClient.getQueryData(notificationKeys.list())).toBeUndefined();
  });
});
