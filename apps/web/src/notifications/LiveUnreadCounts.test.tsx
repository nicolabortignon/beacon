import type {UnreadCounts} from '@beacon/core';
import {act, screen, waitFor, within} from '@testing-library/react';
import type {ReactNode} from 'react';
import {describe, expect, it, vi} from 'vitest';
import {UNREAD_COUNTS_REFRESH_MS} from '../lib/notifications';
import {json} from '../test/mockApi';
import {renderApp} from '../test/renderApp';
import {setScreenWidth} from '../test/screenWidth';
import {UnreadCountsProvider} from '../ui/unread';

const COUNTS = 'GET /api/v1/me/unread-counts';

/** Answers the counts with each of `answers` in turn, staying on the last. */
function countsRoute(...answers: UnreadCounts[]) {
  let call = 0;
  return {[COUNTS]: () => json(answers[Math.min(call++, answers.length - 1)])};
}

const bell = () => within(screen.getByRole('banner')).getByRole('link', {name: /^Notifications/});

describe('unread counts from the server', () => {
  it('shows them on the header bell and the Chat link', async () => {
    renderApp('/', {routes: countsRoute({notifications: 3, chat: 2})});

    await waitFor(() => expect(bell().getAttribute('aria-label')).toBe('Notifications, 3 unread'));
    const nav = screen.getByRole('navigation', {name: 'Main'});
    expect(within(nav).getByRole('link', {name: 'Chat, 2 unread'})).toBeDefined();
  });

  it('shows them on the Notifications tab below 1024px', async () => {
    setScreenWidth(375);
    renderApp('/', {routes: countsRoute({notifications: 4, chat: 0})});

    const nav = await screen.findByRole('navigation', {name: 'Main'});
    expect(await within(nav).findByRole('link', {name: 'Notifications, 4 unread'})).toBeDefined();
  });

  it('checks them again every minute', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const {api} = renderApp('/', {
        routes: countsRoute({notifications: 1, chat: 0}, {notifications: 5, chat: 0})
      });
      await waitFor(() =>
        expect(bell().getAttribute('aria-label')).toBe('Notifications, 1 unread')
      );

      await act(() => vi.advanceTimersByTimeAsync(UNREAD_COUNTS_REFRESH_MS));

      await waitFor(() =>
        expect(bell().getAttribute('aria-label')).toBe('Notifications, 5 unread')
      );
      expect(api.calls(COUNTS)).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('checks them again when the window regains focus', async () => {
    const {api} = renderApp('/', {
      routes: countsRoute({notifications: 1, chat: 0}, {notifications: 2, chat: 0})
    });
    await waitFor(() => expect(bell().getAttribute('aria-label')).toBe('Notifications, 1 unread'));

    act(() => void window.dispatchEvent(new Event('visibilitychange')));

    await waitFor(() => expect(bell().getAttribute('aria-label')).toBe('Notifications, 2 unread'));
    expect(api.calls(COUNTS)).toHaveLength(2);
  });

  it('leaves the counts from further up while the server’s can’t be had', async () => {
    const {api} = renderApp('/', {
      wrapper: ({children}: {children: ReactNode}) => (
        <UnreadCountsProvider value={{notifications: 7, chat: 0}}>{children}</UnreadCountsProvider>
      )
    });

    await waitFor(() => expect(api.calls(COUNTS)).toHaveLength(1));
    expect(bell().getAttribute('aria-label')).toBe('Notifications, 7 unread');
  });

  it('isn’t asked for while nobody is signed in', async () => {
    const {api} = renderApp('/sign-in', {user: null});

    await screen.findByRole('heading', {level: 1});
    expect(api.calls(COUNTS)).toHaveLength(0);
  });
});
