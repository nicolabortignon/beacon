import type {UnreadCounts} from '@beacon/core';
import type {AnnouncementPublishedData} from '@beacon/realtime';
import {act, screen, waitFor, within} from '@testing-library/react';
import {StrictMode} from 'react';
import {describe, expect, it, vi} from 'vitest';
import {UNREAD_COUNTS_REFRESH_MS} from '../lib/notifications';
import {latestSocket, openedSockets} from '../test/fakeWebSocket';
import {member, postFixture, postId} from '../test/fixtures';
import {json, noContent} from '../test/mockApi';
import {renderApp} from '../test/renderApp';
import {renderComponent} from '../test/renderComponent';
import {LIVE_FALLBACK_POLL_MS, useLiveEvent, useLiveResync, useLiveStatus} from './context';
import {HIDDEN_PAUSE_MS} from './keepConnected';
import {LiveUpdates} from './LiveUpdates';

const COUNTS = 'GET /api/v1/me/unread-counts';

/** Answers the counts with each of `answers` in turn, staying on the last. */
function countsRoute(...answers: UnreadCounts[]) {
  let call = 0;
  return {[COUNTS]: () => json(answers[Math.min(call++, answers.length - 1)])};
}

const bell = () => within(screen.getByRole('banner')).getByRole('link', {name: /^Notifications/});

/** The connection the app frame opened, once it has. */
async function connection() {
  await waitFor(() => expect(openedSockets()).toHaveLength(1));
  return latestSocket();
}

describe('the realtime connection', () => {
  it('opens one to its own server once someone is signed in', async () => {
    renderApp('/');

    const socket = await connection();

    expect(socket.url).toBe(`ws://${window.location.host}/api/v1/realtime`);
  });

  it('opens none while nobody is signed in', async () => {
    renderApp('/sign-in', {user: null});

    await screen.findByRole('heading', {level: 1});
    expect(openedSockets()).toHaveLength(0);
  });

  it('closes when the reader signs out', async () => {
    const {user} = renderApp('/');
    const socket = await connection();
    socket.ready();

    await user.click(await screen.findByRole('button', {name: 'Account'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Sign out'}));

    await screen.findByRole('heading', {name: 'Sign in'});
    expect(socket.closedWith).toBe(1000);
    expect(openedSockets()).toHaveLength(1);
  });

  it('opens just one, even when React runs its effects twice (StrictMode)', async () => {
    renderComponent(
      <StrictMode>
        <LiveUpdates>
          <p>Inside</p>
        </LiveUpdates>
      </StrictMode>
    );

    await waitFor(() => expect(openedSockets().length).toBeGreaterThan(0));
    expect(openedSockets().filter(socket => socket.isOpen)).toHaveLength(1);
  });

  it('starts afresh, without the last person’s cursor, for someone else signing in', async () => {
    const {user, api} = renderApp('/', {
      routes: {
        'POST /api/v1/auth/login': () => {
          api.setUser(member);
          return json({user: member});
        }
      }
    });
    const first = await connection();
    first.ready('cursor-1');
    first.send('heartbeat', {}, 'cursor-2');

    await user.click(await screen.findByRole('button', {name: 'Account'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Sign out'}));
    await user.type(await screen.findByRole('textbox', {name: 'Email'}), 'theo@northwind.example');
    await user.type(screen.getByLabelText('Password'), 'correct horse battery staple');
    await user.click(screen.getByRole('button', {name: 'Sign in'}));

    await waitFor(() => expect(openedSockets()).toHaveLength(2));
    expect(first.isOpen).toBe(false);
    expect(latestSocket().url).toBe(`ws://${window.location.host}/api/v1/realtime`);
  });

  it('starts again, once, when the server ended it but the session is fine', async () => {
    const {router} = renderApp('/');
    const socket = await connection();
    socket.ready();

    socket.serverCloses(4001);

    await waitFor(() => expect(openedSockets()).toHaveLength(2));
    latestSocket().ready();
    latestSocket().serverCloses(4001);
    await act(() => new Promise(resolve => setTimeout(resolve, 50)));
    expect(openedSockets()).toHaveLength(2);
    expect(router.state.location.pathname).toBe('/');
  });

  it('signs the reader out here when the server says their session ended', async () => {
    const {api} = renderApp('/');
    const socket = await connection();
    socket.ready();

    api.setUser(null);
    socket.serverCloses(4001);

    expect(await screen.findByRole('heading', {name: 'Sign in'})).toBeDefined();
  });
});

describe('unread counts while live', () => {
  it('brings a new notification’s count in at once', async () => {
    renderApp('/', {routes: countsRoute({notifications: 1, chat: 0}, {notifications: 2, chat: 0})});
    const socket = await connection();
    await waitFor(() => expect(bell().getAttribute('aria-label')).toBe('Notifications, 1 unread'));
    socket.ready();

    socket.send('notification.created', {notificationId: 'n2', kind: 'comment_reply'});

    await waitFor(() => expect(bell().getAttribute('aria-label')).toBe('Notifications, 2 unread'));
  });

  it('checks them every five minutes while live, and every minute otherwise', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const {api} = renderApp('/', {routes: countsRoute({notifications: 0, chat: 0})});
      const socket = await connection();
      await waitFor(() => expect(api.calls(COUNTS)).toHaveLength(1));
      socket.ready();
      /** Lets `ms` go by with the server's heartbeats every 20 seconds, as a live one sends. */
      const stayLive = async (ms: number) => {
        for (let left = ms; left > 0; left -= 20_000) {
          await act(() => vi.advanceTimersByTimeAsync(Math.min(left, 20_000)));
          socket.send('heartbeat', {});
        }
      };

      await stayLive(UNREAD_COUNTS_REFRESH_MS);
      expect(api.calls(COUNTS)).toHaveLength(1);
      await stayLive(LIVE_FALLBACK_POLL_MS - UNREAD_COUNTS_REFRESH_MS);
      await waitFor(() => expect(api.calls(COUNTS)).toHaveLength(2));

      // The connection drops: back to every minute until it's live again.
      socket.serverCloses(1006);
      await act(() => vi.advanceTimersByTimeAsync(UNREAD_COUNTS_REFRESH_MS));
      await waitFor(() => expect(api.calls(COUNTS)).toHaveLength(3));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('listening from a component', () => {
  function Probe({
    onPublished,
    onResync
  }: {
    onPublished: (data: AnnouncementPublishedData) => void;
    onResync: () => void;
  }) {
    useLiveEvent('announcement.published', onPublished);
    useLiveResync(onResync);
    return <p>{`Status: ${useLiveStatus()}`}</p>;
  }

  it('hears the events it asks for, and resyncs, while mounted', async () => {
    const onPublished = vi.fn();
    const onResync = vi.fn();
    const {unmount} = renderComponent(
      <LiveUpdates>
        <Probe onPublished={onPublished} onResync={onResync} />
      </LiveUpdates>
    );
    const socket = await connection();
    socket.ready();
    expect(screen.getByText('Status: open')).toBeDefined();

    const published = {announcementId: 'a1', postId: postId(1), groupId: 'g1'};
    socket.send('announcement.published', published);
    socket.send('resync', {});

    expect(onPublished).toHaveBeenCalledExactlyOnceWith(published, expect.anything());
    expect(onResync).toHaveBeenCalledOnce();

    unmount();
    expect(socket.closedWith).toBe(1000);
  });
});

describe('a tab in the background', () => {
  it('lets the connection go, then resumes it and catches up when shown again', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    let visibility: DocumentVisibilityState = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    const setVisibility = (state: DocumentVisibilityState) => {
      visibility = state;
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
    };
    try {
      let commentCount = 0;
      const {api} = renderApp('/', {
        routes: {
          'GET /api/v1/feed': () =>
            json({items: [postFixture(1, {commentCount})], nextCursor: null, seenPostId: null}),
          'POST /api/v1/feed/seen': () => noContent()
        }
      });
      const feed = await screen.findByRole('feed', {name: 'Home feed'});
      const socket = await connection();
      socket.ready('cursor-1');

      setVisibility('hidden');
      // The server's heartbeats keep coming while the tab is hidden.
      for (let left = HIDDEN_PAUSE_MS; left > 0; left -= 20_000) {
        if (socket.isOpen) socket.send('heartbeat', {}, 'cursor-1');
        await act(() => vi.advanceTimersByTimeAsync(Math.min(left, 20_000)));
      }
      expect(socket.closedWith).toBe(1000);

      // Much happened meanwhile: too much, or too long ago, to replay.
      commentCount = 4;
      setVisibility('visible');
      await waitFor(() => expect(openedSockets()).toHaveLength(2));
      expect(latestSocket().url).toBe(
        `ws://${window.location.host}/api/v1/realtime?cursor=cursor-1`
      );
      const feedChecks = api.calls('GET /api/v1/feed').length;
      latestSocket().send('resync', {});
      latestSocket().ready();

      expect(await within(feed).findByRole('button', {name: '4 comments'})).toBeDefined();
      expect(api.calls('GET /api/v1/feed').length).toBeGreaterThan(feedChecks);
      expect(within(feed).getAllByRole('article')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
