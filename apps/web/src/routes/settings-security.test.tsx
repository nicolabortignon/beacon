import type {Session} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {currentSession, otherSessions} from '../test/fixtures';
import {json, noContent} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

beforeEach(() => {
  // Relative times ("Active yesterday") are worked out from now; timers stay real.
  vi.useFakeTimers({toFake: ['Date']});
  vi.setSystemTime(new Date('2026-12-30T12:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

/** A server holding the signed-in person's sessions, which the test can revoke. */
function renderSecurity() {
  let sessions: Session[] = [...otherSessions, currentSession];
  const rendered = renderApp('/settings/security', {
    routes: {
      'GET /api/v1/me/sessions': () => json({items: sessions}),
      'DELETE /api/v1/me/sessions/:id': ({params}) => {
        sessions = sessions.filter(session => session.id !== params.id);
        return noContent();
      },
      'POST /api/v1/me/sessions/revoke-others': () => {
        const revoked = sessions.filter(session => !session.current).length;
        sessions = sessions.filter(session => session.current);
        return json({revoked});
      }
    }
  });
  return rendered;
}

const deviceList = () => screen.findByRole('list', {name: 'Signed-in devices'});

describe('security settings', () => {
  it('lists signed-in devices, this one first, with when they were last active', async () => {
    renderSecurity();

    const items = within(await deviceList()).getAllByRole('listitem');
    expect(items.map(item => item.querySelector('p')?.textContent)).toEqual([
      'Safari on macOS',
      'Firefox on Windows',
      'Beacon app on iOS'
    ]);
    expect(within(items[0]!).getByText('This device')).toBeDefined();
    expect(items[0]!.textContent).toContain('Active now · 192.0.2.10 · Signed in 20 Dec 2026');
    expect(items[1]!.textContent).toContain('Active 18 hours ago · 198.51.100.7');
    expect(items[2]!.textContent).toContain('Active 2 days ago · Signed in 5 Dec 2026');
    expect(within(items[0]!).queryByRole('button')).toBeNull();
    await waitFor(() => expect(document.title).toBe('Security · Northwind'));
  });

  it('says that its own sign-out button is for this device', async () => {
    // Just under "If you don't recognise one, sign it out", a bare "Sign out" read as signing out
    // a device you don't recognise.
    renderSecurity();
    await deviceList();

    expect(screen.getByRole('button', {name: 'Sign out of this device'})).toBeDefined();
    expect(screen.queryByRole('button', {name: 'Sign out'})).toBeNull();
  });

  it('signs out one other device', async () => {
    const {user, api} = renderSecurity();
    await deviceList();

    await user.click(screen.getByRole('button', {name: 'Sign out of Firefox on Windows'}));

    expect(await screen.findByText('Signed out of Firefox on Windows.')).toBeDefined();
    const [revoke] = api.calls('DELETE /api/v1/me/sessions/:id');
    expect(revoke?.path).toBe(`/api/v1/me/sessions/${otherSessions[0]!.id}`);
    expect(revoke?.headers.get('X-Beacon-Client')).toBe('web');
    const list = screen.getByRole('list', {name: 'Signed-in devices'});
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(2));
    // The row and its button are gone, so focus moves to the list's heading, not the page body.
    const heading = screen.getByRole('heading', {level: 2, name: 'Signed-in devices'});
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('signs out of every other device after confirming', async () => {
    const {user, api} = renderSecurity();
    await deviceList();

    await user.click(screen.getByRole('button', {name: 'Sign out of other devices'}));
    const dialog = await screen.findByRole('alertdialog');
    expect(
      within(dialog).getByRole('heading', {name: 'Sign out of 2 other devices?'})
    ).toBeDefined();
    await user.click(within(dialog).getByRole('button', {name: 'Sign out'}));

    expect(await screen.findByText('Signed out of 2 other devices.')).toBeDefined();
    const [revokeOthers] = api.calls('POST /api/v1/me/sessions/revoke-others');
    expect(revokeOthers?.headers.get('X-Beacon-Client')).toBe('web');
    await waitFor(() =>
      expect(screen.queryByRole('button', {name: 'Sign out of other devices'})).toBeNull()
    );
    const heading = screen.getByRole('heading', {level: 2, name: 'Signed-in devices'});
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('keeps every device when the confirmation is cancelled', async () => {
    const {user, api} = renderSecurity();
    await deviceList();

    await user.click(screen.getByRole('button', {name: 'Sign out of other devices'}));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', {name: 'Cancel'}));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(api.calls('POST /api/v1/me/sessions/revoke-others')).toHaveLength(0);
  });

  it('signs out of this device', async () => {
    const {user, router} = renderSecurity();
    await deviceList();

    await user.click(screen.getByRole('button', {name: 'Sign out of this device'}));

    expect(await screen.findByRole('heading', {level: 1, name: 'Sign in'})).toBeDefined();
    expect(router.state.location.pathname).toBe('/sign-in');
  });

  it('says when a device could not be signed out', async () => {
    const {user, api} = renderSecurity();
    await deviceList();
    api.on('DELETE /api/v1/me/sessions/:id', () => new Response('Bad gateway', {status: 502}));

    await user.click(screen.getByRole('button', {name: 'Sign out of Beacon app on iOS'}));

    expect(
      await screen.findByText(
        'Beacon app on iOS wasn’t signed out. Beacon ran into a problem. Try again in a moment.'
      )
    ).toBeDefined();
  });

  it('signs the device out when the reader tries again from the toast', async () => {
    const {user, api} = renderSecurity();
    await deviceList();
    let failing = true;
    api.on('DELETE /api/v1/me/sessions/:id', () =>
      failing ? new Response('Bad gateway', {status: 502}) : noContent()
    );

    await user.click(screen.getByRole('button', {name: 'Sign out of Beacon app on iOS'}));
    await screen.findByText(/^Beacon app on iOS wasn’t signed out\./);
    failing = false;
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    expect(await screen.findByText('Signed out of Beacon app on iOS.')).toBeDefined();
    expect(api.calls('DELETE /api/v1/me/sessions/:id').map(call => call.path)).toEqual([
      `/api/v1/me/sessions/${otherSessions[1]!.id}`,
      `/api/v1/me/sessions/${otherSessions[1]!.id}`
    ]);
  });

  it('offers to try again when the devices cannot be loaded', async () => {
    const {user, api} = renderSecurity();
    await deviceList();
    api.on('GET /api/v1/me/sessions', () => new Response('Bad gateway', {status: 502}));
    // Leave and come back, so the list is fetched again and fails.
    const settingsNav = () => screen.getByRole('navigation', {name: 'Settings'});
    await user.click(within(settingsNav()).getByRole('link', {name: 'Profile'}));
    await screen.findByRole('heading', {level: 1, name: 'Edit profile'});
    await user.click(within(settingsNav()).getByRole('link', {name: 'Security'}));

    expect(
      await screen.findByRole('heading', {name: 'Your devices couldn’t be loaded'})
    ).toBeDefined();
    api.on('GET /api/v1/me/sessions', () => json({items: [currentSession]}));
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    expect(await screen.findByText('Safari on macOS')).toBeDefined();
  });
});

/** What the page element says about its width. */
const pageWidth = () =>
  document.querySelector<HTMLElement>('[data-page-width]')?.dataset.pageWidth;

describe('security settings’ width', () => {
  it('keeps to a form’s width, its sign-out button within it', async () => {
    renderSecurity();

    await deviceList();
    expect(pageWidth()).toBe('form');
    const page = document.querySelector<HTMLElement>('[data-page-width]')!;
    expect(
      within(page).getByRole('button', {name: 'Sign out of this device'})
    ).toBeDefined();
  });
});
