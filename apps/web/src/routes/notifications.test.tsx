import type {Notification, UnreadCounts} from '@beacon/core';
import {act, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {UNREAD_COUNTS_REFRESH_MS} from '../lib/notifications';
import {lastAnnouncement} from '../test/announcements';
import {commentId, commentsPageFixture} from '../test/engagementFixtures';
import {admin, postFixture, postId, summaryOf} from '../test/fixtures';
import {json, type MockRoutes, problem} from '../test/mockApi';
import {
  notificationFixture,
  notificationsFixture,
  notificationsPageFixture
} from '../test/notificationFixtures';
import {renderApp} from '../test/renderApp';

const LIST = 'GET /api/v1/me/notifications';
const COUNTS = 'GET /api/v1/me/unread-counts';
const MARK_ONE = 'POST /api/v1/me/notifications/:id/read';
const MARK_ALL = 'POST /api/v1/me/notifications/read';

/** The post every notification here is about, and its (empty) comments. */
const postRoutes: MockRoutes = {
  'GET /api/v1/posts/:id': () => json(postFixture(1)),
  'GET /api/v1/posts/:id/comments': () => json(commentsPageFixture([]))
};

function renderNotifications(
  notifications: Notification[],
  {
    counts = {notifications: 0, chat: 0},
    routes = {}
  }: {counts?: UnreadCounts; routes?: MockRoutes} = {}
) {
  return renderApp('/notifications', {
    routes: {
      [LIST]: () => json(notificationsPageFixture(notifications)),
      [COUNTS]: () => json(counts),
      ...postRoutes,
      ...routes
    }
  });
}

/** The list, once its notifications have loaded (every one here is in Design). */
async function list() {
  const grid = await screen.findByRole('grid', {name: 'Notifications'});
  await within(grid).findAllByRole('row', {name: /in Design/});
  return grid;
}
const bellLabel = () =>
  within(screen.getByRole('banner'))
    .getByRole('link', {name: /^Notifications/})
    .getAttribute('aria-label');

/** Resolves when `release` is called: a request still on its way. */
function held() {
  let release: () => void = () => {};
  const until = new Promise<void>(resolve => {
    release = resolve;
  });
  return {until, release};
}

describe('the notifications page', () => {
  it('lists what happened, newest first, with the excerpt and when', async () => {
    renderNotifications([
      notificationFixture(3, {kind: 'comment_reply', actor: summaryOf(admin), excerpt: 'Agreed!'}),
      notificationFixture(2, {kind: 'post_comment', readAt: '2027-01-01T09:00:00Z'}),
      notificationFixture(1, {kind: 'poll_closed', excerpt: 'Where should we meet?'})
    ]);

    const rows = within(await list()).getAllByRole('row');
    expect(rows.map(row => row.textContent)).toEqual([
      expect.stringContaining('Priya Raman replied to your comment in DesignAgreed!'),
      expect.stringContaining('Theo Mensah commented on your post in Design'),
      expect.stringContaining(
        'Theo Mensah closed a poll you voted in, in DesignWhere should we meet?'
      )
    ]);
    expect(rows[0]?.querySelector('time')?.dateTime).toBe(notificationFixture(3).createdAt);
    expect(rows.map(row => row.getAttribute('aria-label')?.startsWith('Unread'))).toEqual([
      true,
      false,
      true
    ]);
    expect(screen.getByRole('heading', {level: 1, name: 'Notifications'})).toBeDefined();
    await waitFor(() => expect(document.title).toBe('Notifications · Northwind'));
  });

  it('spans the page, with Mark all as read at the end of its heading', async () => {
    renderNotifications([notificationFixture(1)]);

    const heading = await screen.findByRole('heading', {level: 1, name: 'Notifications'});
    const markAll = await screen.findByRole('button', {name: 'Mark all as read'});
    const page = document.querySelector<HTMLElement>('[data-page-width]');
    expect(page?.dataset.pageWidth).toBe('full');
    // The heading block runs across the page, the button after the heading in it.
    expect(heading.parentElement?.parentElement).toBe(markAll.parentElement);
    expect(heading.parentElement?.parentElement?.parentElement).toBe(page);
  });

  it('says so when there are none', async () => {
    renderNotifications([]);

    expect(await screen.findByRole('heading', {name: 'You’re all caught up'})).toBeDefined();
    expect(screen.queryByRole('button', {name: 'Mark all as read'})).toBeNull();
  });

  it('explains when they can’t be loaded, and tries again', async () => {
    let attempts = 0;
    const {user} = renderNotifications([], {
      routes: {
        [LIST]: () =>
          ++attempts === 1
            ? new Response(null, {status: 500})
            : json(notificationsPageFixture([notificationFixture(1)]))
      }
    });

    expect(
      await screen.findByRole('heading', {name: 'Your notifications couldn’t be loaded'})
    ).toBeDefined();
    expect(screen.getByText('Beacon ran into a problem. Try again in a moment.')).toBeDefined();

    await user.click(screen.getByRole('button', {name: 'Try again'}));

    expect(await within(await list()).findAllByRole('row')).toHaveLength(1);
  });

  it('opens the post, marking the notification read at once', async () => {
    const answer = held();
    const {user, api, router} = renderNotifications(notificationsFixture(2, 2), {
      counts: {notifications: 2, chat: 0},
      routes: {
        [MARK_ONE]: async () => {
          await answer.until;
          return json({notifications: 0, chat: 0});
        }
      }
    });
    await waitFor(() => expect(bellLabel()).toBe('Notifications, 2 unread'));

    await user.click(within(await list()).getAllByRole('row')[0]!);

    await waitFor(() => expect(router.state.location.pathname).toBe(`/posts/${postId(1)}`));
    expect(api.calls(MARK_ONE).map(request => request.params.id)).toEqual([
      notificationFixture(2).id
    ]);
    // One fewer at once; then what the server says.
    expect(bellLabel()).toBe('Notifications, 1 unread');
    answer.release();
    await waitFor(() => expect(bellLabel()).toBe('Notifications'));
  });

  it('opens a comment in place, from the keyboard', async () => {
    const reply = notificationFixture(1, {
      kind: 'comment_reply',
      commentId: commentId(9),
      commentParentId: commentId(7)
    });
    const {user, router} = renderNotifications([reply], {
      routes: {[MARK_ONE]: () => json({notifications: 0, chat: 0})}
    });
    const grid = await list();

    within(grid).getAllByRole('row')[0]!.focus();
    await user.keyboard('{Enter}');

    await waitFor(() => expect(router.state.location.pathname).toBe(`/posts/${postId(1)}`));
    expect(router.state.location.search).toEqual({comment: commentId(7), reply: commentId(9)});
  });

  it('doesn’t mark a notification that’s already read', async () => {
    const {user, api, router} = renderNotifications([
      notificationFixture(1, {readAt: '2027-01-01T09:00:00Z'})
    ]);

    await user.click(within(await list()).getAllByRole('row')[0]!);

    await waitFor(() => expect(router.state.location.pathname).toBe(`/posts/${postId(1)}`));
    expect(api.calls(MARK_ONE)).toHaveLength(0);
  });

  it('marks all as read, up to the newest shown, and says so', async () => {
    let marked = false;
    const {user, api} = renderNotifications([], {
      counts: {notifications: 3, chat: 0},
      routes: {
        [LIST]: () =>
          json(
            notificationsPageFixture(
              notificationsFixture(3, 3, {readAt: marked ? '2027-01-01T10:00:00Z' : null})
            )
          ),
        [MARK_ALL]: () => {
          marked = true;
          return json({notifications: 0, chat: 0});
        }
      }
    });
    const grid = await list();
    expect(within(grid).getAllByRole('row', {name: /^Unread/})).toHaveLength(3);

    await user.click(screen.getByRole('button', {name: 'Mark all as read'}));

    expect(within(grid).queryAllByRole('row', {name: /^Unread/})).toHaveLength(0);
    expect(api.calls(MARK_ALL).map(request => request.body)).toEqual([
      {upTo: notificationFixture(3).id}
    ]);
    await waitFor(() => expect(lastAnnouncement()).toBe('All notifications marked as read.'));
    expect(bellLabel()).toBe('Notifications');
    // The button goes with the last unread one; focus goes to the list.
    expect(screen.queryByRole('button', {name: 'Mark all as read'})).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(within(grid).getAllByRole('row')[0]));
  });

  it('keeps them read while the request is on its way, then loads the list afresh', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      // The server: three unread until the request to mark them read has been answered.
      let marked = false;
      const answer = held();
      const {user, api} = renderNotifications([], {
        routes: {
          [LIST]: () =>
            json(
              notificationsPageFixture(
                notificationsFixture(3, 3, {readAt: marked ? '2027-01-01T10:00:00Z' : null})
              )
            ),
          [COUNTS]: () => json({notifications: marked ? 0 : 3, chat: 0}),
          [MARK_ALL]: async () => {
            await answer.until;
            marked = true;
            return json({notifications: 0, chat: 0});
          }
        }
      });
      const grid = await list();
      await waitFor(() => expect(bellLabel()).toBe('Notifications, 3 unread'));

      await user.click(screen.getByRole('button', {name: 'Mark all as read'}));
      expect(within(grid).queryAllByRole('row', {name: /^Unread/})).toHaveLength(0);
      // The minute's check lands before the server has marked them: it still counts three.
      const countsBefore = api.calls(COUNTS).length;
      await act(() => vi.advanceTimersByTimeAsync(UNREAD_COUNTS_REFRESH_MS));
      await waitFor(() => expect(api.calls(COUNTS).length).toBeGreaterThan(countsBefore));

      expect(bellLabel()).toBe('Notifications');
      expect(within(grid).queryAllByRole('row', {name: /^Unread/})).toHaveLength(0);

      const listsBefore = api.calls(LIST).length;
      answer.release();
      await waitFor(() => expect(api.calls(LIST).length).toBeGreaterThan(listsBefore));
      await waitFor(() => expect(lastAnnouncement()).toBe('All notifications marked as read.'));
      expect(within(grid).getAllByRole('row')).toHaveLength(3);
      expect(within(grid).queryAllByRole('row', {name: /^Unread/})).toHaveLength(0);
      expect(bellLabel()).toBe('Notifications');
    } finally {
      vi.useRealTimers();
    }
  });

  it('still shows more when asked just before marking all read', async () => {
    let marked = false;
    const nextPage = held();
    const answer = held();
    const readAt = () => (marked ? '2027-01-01T10:00:00Z' : null);
    const {user, api} = renderNotifications([], {
      counts: {notifications: 25, chat: 0},
      routes: {
        [LIST]: async ({url}) => {
          if (url.searchParams.get('cursor') !== 'page-2') {
            return json(
              notificationsPageFixture(notificationsFixture(20, 30, {readAt: readAt()}), 'page-2')
            );
          }
          await nextPage.until;
          return json(notificationsPageFixture(notificationsFixture(5, 10, {readAt: readAt()})));
        },
        [MARK_ALL]: async () => {
          await answer.until;
          marked = true;
          return json({notifications: 0, chat: 0});
        }
      }
    });
    const grid = await list();
    await waitFor(() => expect(within(grid).getAllByRole('row')).toHaveLength(20));

    await user.click(screen.getByRole('button', {name: 'Show more notifications'}));
    await waitFor(() => expect(api.calls(LIST)).toHaveLength(2));
    await user.click(screen.getByRole('button', {name: 'Mark all as read'}));
    nextPage.release();

    // The next page wasn't dropped, and what it brought is older than the newest shown: read too.
    await waitFor(() => expect(within(grid).getAllByRole('row')).toHaveLength(25));
    expect(within(grid).queryAllByRole('row', {name: /^Unread/})).toHaveLength(0);
    expect(api.calls(MARK_ALL).map(request => request.body)).toEqual([
      {upTo: notificationFixture(30).id}
    ]);

    answer.release();
    await waitFor(() => expect(lastAnnouncement()).toBe('All notifications marked as read.'));
    await waitFor(() => expect(within(grid).getAllByRole('row')).toHaveLength(25));
    expect(within(grid).queryAllByRole('row', {name: /^Unread/})).toHaveLength(0);
  });

  it('puts them back and says why when they couldn’t all be marked read', async () => {
    const {user} = renderNotifications(notificationsFixture(2, 2), {
      counts: {notifications: 2, chat: 0},
      routes: {[MARK_ALL]: () => problem(429, 'rate_limited', {}, {'Retry-After': '30'})}
    });
    const grid = await list();

    await user.click(screen.getByRole('button', {name: 'Mark all as read'}));

    expect(
      await screen.findByText(/^Your notifications weren’t marked as read\. Too many attempts\./)
    ).toBeDefined();
    expect(within(grid).getAllByRole('row', {name: /^Unread/})).toHaveLength(2);
    expect(bellLabel()).toBe('Notifications, 2 unread');
    expect(screen.getByRole('button', {name: 'Mark all as read'})).toBeDefined();
  });

  it('loads the list afresh when the unread count rises', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      let counted = 0;
      let listed = 0;
      renderNotifications([], {
        routes: {
          [COUNTS]: () => json({notifications: ++counted === 1 ? 1 : 2, chat: 0}),
          [LIST]: () =>
            json(notificationsPageFixture(notificationsFixture(++listed === 1 ? 1 : 2, 2)))
        }
      });
      const grid = await list();
      await waitFor(() => expect(bellLabel()).toBe('Notifications, 1 unread'));
      expect(within(grid).getAllByRole('row')).toHaveLength(1);

      await act(() => vi.advanceTimersByTimeAsync(UNREAD_COUNTS_REFRESH_MS));

      await waitFor(() => expect(within(grid).getAllByRole('row')).toHaveLength(2));
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks for the unread counts once a minute, as other pages do', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const {api, router} = renderApp('/', {
        routes: {
          [LIST]: () => json(notificationsPageFixture(notificationsFixture(1, 1))),
          [COUNTS]: () => json({notifications: 1, chat: 0})
        }
      });
      await waitFor(() => expect(bellLabel()).toBe('Notifications, 1 unread'));
      await act(() => vi.advanceTimersByTimeAsync(UNREAD_COUNTS_REFRESH_MS / 2));

      await act(() => router.navigate({to: '/notifications'}));
      await list();
      await act(() => vi.advanceTimersByTimeAsync(UNREAD_COUNTS_REFRESH_MS));

      // On arrival, and half a minute later: the app frame's check only.
      expect(api.calls(COUNTS)).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows more when asked, under those already shown', async () => {
    const {user, api} = renderNotifications([], {
      routes: {
        [LIST]: ({url}) =>
          url.searchParams.get('cursor') === 'page-2'
            ? json(notificationsPageFixture(notificationsFixture(5, 5)))
            : json(notificationsPageFixture(notificationsFixture(20, 30), 'page-2'))
      }
    });
    const grid = await list();
    await waitFor(() => expect(within(grid).getAllByRole('row')).toHaveLength(20));

    await user.click(screen.getByRole('button', {name: 'Show more notifications'}));

    await waitFor(() => expect(within(grid).getAllByRole('row')).toHaveLength(25));
    const requests = api.calls(LIST);
    expect(requests.at(-1)?.url.searchParams.get('cursor')).toBe('page-2');
    // The list is as tall as its rows: nothing in it loads more as it scrolls.
    expect(grid.querySelector('[data-testid="loadMoreSentinel"]')).toBeNull();
    expect(screen.queryByRole('button', {name: 'Show more notifications'})).toBeNull();
  });

  it('offers to try again when more can’t be loaded', async () => {
    let attempts = 0;
    const {user} = renderNotifications([], {
      routes: {
        [LIST]: ({url}) => {
          if (url.searchParams.get('cursor') !== 'page-2') {
            return json(notificationsPageFixture(notificationsFixture(20, 30), 'page-2'));
          }
          return ++attempts === 1
            ? new Response('Bad gateway', {status: 502})
            : json(notificationsPageFixture(notificationsFixture(5, 5)));
        }
      }
    });
    const grid = await list();
    await waitFor(() => expect(within(grid).getAllByRole('row')).toHaveLength(20));

    await user.click(screen.getByRole('button', {name: 'Show more notifications'}));

    const alert = await screen.findByRole('alert');
    expect(
      within(alert).getByRole('heading', {name: 'More notifications couldn’t be loaded'})
    ).toBeDefined();
    await user.click(within(alert).getByRole('button', {name: 'Try again'}));
    await waitFor(() => expect(within(grid).getAllByRole('row')).toHaveLength(25));
  });
});
