import type {Session} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {currentSession, otherSessions, owner} from '../test/fixtures';
import {json, type MockRoutes, noContent, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

beforeEach(() => {
  // Relative times ("Active yesterday") are worked out from now; timers stay real.
  vi.useFakeTimers({toFake: ['Date']});
  vi.setSystemTime(new Date('2026-12-30T12:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

/**
 * A server holding the signed-in person's sessions, which the test can revoke. Changing the
 * password ends the other sessions, as the server does.
 */
function renderSecurity(routes: MockRoutes = {}) {
  let sessions: Session[] = [...otherSessions, currentSession];
  const rendered = renderApp('/settings/security', {
    routes: {
      'POST /api/v1/me/password': () => {
        const sessionsEnded = sessions.filter(session => !session.current).length;
        sessions = sessions.filter(session => session.current);
        return json({sessionsEnded});
      },
      'GET /api/v1/me/sessions': () => json({items: sessions}),
      'DELETE /api/v1/me/sessions/:id': ({params}) => {
        sessions = sessions.filter(session => session.id !== params.id);
        return noContent();
      },
      'POST /api/v1/me/sessions/revoke-others': () => {
        const revoked = sessions.filter(session => !session.current).length;
        sessions = sessions.filter(session => session.current);
        return json({revoked});
      },
      ...routes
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

  it('says the page is about your password and your devices', async () => {
    renderSecurity();
    await deviceList();

    expect(
      screen.getByText(
        'Your password, and the devices signed in to your account. If you don’t recognise a ' +
          'device, sign it out.'
      )
    ).toBeDefined();
  });

  it('says that its own sign-out button is for this device', async () => {
    // Just under "If you don't recognise a device, sign it out", a bare "Sign out" read as signing
    // out a device you don't recognise.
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

describe('security settings: password', () => {
  const OLD = 'old harbour lantern';
  const NEW = 'quiet harbour lantern';

  const currentField = () => screen.getByLabelText('Current password');
  const newField = () => screen.getByLabelText('New password');
  const confirmField = () => screen.getByLabelText('Confirm new password');

  async function changePassword(
    user: ReturnType<typeof renderApp>['user'],
    {
      current = OLD,
      next = NEW,
      confirmation = next
    }: {current?: string; next?: string; confirmation?: string} = {}
  ) {
    await screen.findByRole('heading', {level: 2, name: 'Password'});
    if (current) await user.type(currentField(), current);
    if (next) await user.type(newField(), next);
    if (confirmation) await user.type(confirmField(), confirmation);
    await user.click(screen.getByRole('button', {name: 'Change password'}));
  }

  it('asks for the current password and the new one twice, above the devices', async () => {
    renderSecurity();

    const heading = await screen.findByRole('heading', {level: 2, name: 'Password'});
    const devices = screen.getByRole('heading', {level: 2, name: 'Signed-in devices'});
    const order = heading.compareDocumentPosition(devices);
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Filed by password managers under the right account.
    const email = screen.getByRole<HTMLInputElement>('textbox', {name: 'Email'});
    expect(email.value).toBe(owner.email);
    expect(email.readOnly).toBe(true);
    expect(email.getAttribute('autocomplete')).toBe('username');
    expect(currentField().getAttribute('type')).toBe('password');
    expect(currentField().getAttribute('autocomplete')).toBe('current-password');
    expect(newField().getAttribute('type')).toBe('password');
    expect(newField().getAttribute('autocomplete')).toBe('new-password');
    expect(confirmField().getAttribute('type')).toBe('password');
    expect(confirmField().getAttribute('autocomplete')).toBe('new-password');
    const rules = document.getElementById(
      newField().getAttribute('aria-describedby')?.split(' ')[0] ?? ''
    );
    expect(rules?.textContent).toBe(
      'Use at least 12 characters. Avoid common passwords, your name, your email address and ' +
        'your organisation’s name.'
    );
    expect(screen.getByRole('button', {name: 'Change password'})).toBeDefined();
  });

  it('asks for every field before sending anything', async () => {
    const {user, api} = renderSecurity();
    await screen.findByRole('heading', {level: 2, name: 'Password'});

    await user.click(screen.getByRole('button', {name: 'Change password'}));

    expect(await screen.findByText('Enter your current password.')).toBeDefined();
    expect(screen.getByText('Enter a new password.')).toBeDefined();
    expect(screen.getByText('Enter the new password again.')).toBeDefined();
    expect(api.calls('POST /api/v1/me/password')).toHaveLength(0);
  });

  it('catches a confirmation that doesn’t match without asking the server', async () => {
    const {user, api} = renderSecurity();

    await changePassword(user, {confirmation: 'quiet harbour lanterns'});

    expect(await screen.findByText('The passwords don’t match.')).toBeDefined();
    expect(api.calls('POST /api/v1/me/password')).toHaveLength(0);
    // Focus moves to the field to fix, so its label and error are read out.
    await waitFor(() => expect(document.activeElement).toBe(confirmField()));
  });

  it('says the passwords don’t match when sent, not as the field loses focus', async () => {
    // Shown as the field lost focus, on the way to the button, the message pushed the button down
    // from under the pointer: the click never landed, and focus stayed on the button.
    const {user} = renderSecurity();
    await screen.findByRole('heading', {level: 2, name: 'Password'});
    await user.type(currentField(), OLD);
    await user.type(newField(), NEW);
    await user.type(confirmField(), 'quiet harbour lanterns');
    await user.tab();
    expect(screen.queryByText('The passwords don’t match.')).toBeNull();

    await user.click(screen.getByRole('button', {name: 'Change password'}));

    expect(await screen.findByText('The passwords don’t match.')).toBeDefined();
    await waitFor(() => expect(document.activeElement).toBe(confirmField()));
    // Typing again takes the message away until the next try.
    await user.type(confirmField(), '{Backspace}');
    expect(screen.queryByText('The passwords don’t match.')).toBeNull();
  });

  it('focuses the first field to fix when several are', async () => {
    const {user} = renderSecurity();

    await changePassword(user, {current: '', confirmation: 'quiet harbour lanterns'});

    expect(await screen.findByText('Enter your current password.')).toBeDefined();
    await waitFor(() => expect(document.activeElement).toBe(currentField()));
  });

  it('changes the password, clears the fields and refreshes the devices', async () => {
    const {user, api, router} = renderSecurity();
    const list = await deviceList();
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    const loads = api.calls('GET /api/v1/me/sessions').length;

    await changePassword(user);

    expect(
      await screen.findByText('Password changed. Other devices were signed out.')
    ).toBeDefined();
    const [change] = api.calls('POST /api/v1/me/password');
    expect(change?.body).toEqual({currentPassword: OLD, newPassword: NEW});
    expect(change?.headers.get('X-Beacon-Client')).toBe('web');
    expect(currentField()).toHaveProperty('value', '');
    expect(newField()).toHaveProperty('value', '');
    expect(confirmField()).toHaveProperty('value', '');
    // Empty again, but not wrong: nothing to fix until the next try.
    expect(screen.queryByText('Enter your current password.')).toBeNull();
    await waitFor(() => expect(api.calls('GET /api/v1/me/sessions').length).toBeGreaterThan(loads));
    await waitFor(() =>
      expect(
        within(screen.getByRole('list', {name: 'Signed-in devices'})).getAllByRole('listitem')
      ).toHaveLength(1)
    );
    // Still signed in, here.
    expect(router.state.location.pathname).toBe('/settings/security');
  });

  it('says only that the password changed when no other device was signed in', async () => {
    const {user} = renderSecurity({'POST /api/v1/me/password': () => json({sessionsEnded: 0})});

    await changePassword(user);

    expect(await screen.findByText('Password changed.')).toBeDefined();
    expect(screen.queryByText(/Other devices were signed out/)).toBeNull();
  });

  it('puts a wrong current password on its field, and focuses it', async () => {
    const {user, router} = renderSecurity({
      'POST /api/v1/me/password': () =>
        problem(422, 'validation_failed', {
          errors: [{field: 'currentPassword', message: 'Your current password is incorrect.'}]
        })
    });

    await changePassword(user);

    expect(await screen.findByText('Your current password is incorrect.')).toBeDefined();
    await waitFor(() => expect(document.activeElement).toBe(currentField()));
    expect(currentField().getAttribute('aria-invalid')).toBe('true');
    expect(router.state.location.pathname).toBe('/settings/security');
  });

  it('marks each field the server refused, focusing the first', async () => {
    const {user} = renderSecurity({
      'POST /api/v1/me/password': () =>
        problem(422, 'validation_failed', {
          errors: [
            {field: 'newPassword', message: 'Choose a password that isn’t your current one.'},
            {field: 'currentPassword', message: 'Your current password is incorrect.'}
          ]
        })
    });

    await changePassword(user);

    expect(await screen.findByText('Your current password is incorrect.')).toBeDefined();
    expect(screen.getByText('Choose a password that isn’t your current one.')).toBeDefined();
    expect(newField().getAttribute('aria-invalid')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(currentField()));
  });

  it('puts a new password that is too easy to guess on its field', async () => {
    const reason = 'Choose a password that isn’t based on your name.';
    const {user} = renderSecurity({
      'POST /api/v1/me/password': () =>
        problem(422, 'weak_password', {
          detail: reason,
          errors: [{field: 'newPassword', message: reason}]
        })
    });

    await changePassword(user);

    expect(await screen.findByText(reason)).toBeDefined();
    await waitFor(() => expect(document.activeElement).toBe(newField()));
  });

  it('says when to try again after too many attempts, and focuses the message', async () => {
    const {user} = renderSecurity({
      'POST /api/v1/me/password': () => problem(429, 'rate_limited', {}, {'Retry-After': '120'})
    });

    await changePassword(user);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Too many attempts. Try again in 2 minutes.');
    await waitFor(() => expect(document.activeElement).toBe(alert));
  });

  it('says when Beacon couldn’t be reached, keeping what was typed', async () => {
    const {user, api} = renderSecurity();
    api.on('POST /api/v1/me/password', () => {
      throw new TypeError('Failed to fetch');
    });

    await changePassword(user);

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Beacon couldn’t be reached.'
    );
    expect(currentField()).toHaveProperty('value', OLD);
  });
});
