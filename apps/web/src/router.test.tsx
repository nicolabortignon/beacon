import {screen, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {json, problem} from './test/mockApi';
import {renderApp} from './test/renderApp';

describe('route guards', () => {
  it('send every page to setup until the organisation exists', async () => {
    const {router} = renderApp('/people', {needsSetup: true, user: null});

    expect(await screen.findByRole('heading', {level: 1, name: 'Set up Beacon'})).toBeDefined();
    expect(router.state.location.pathname).toBe('/setup');
  });

  it('send the sign-in page to setup too', async () => {
    const {router} = renderApp('/sign-in', {needsSetup: true, user: null});

    await screen.findByRole('heading', {name: 'Set up Beacon'});
    expect(router.state.location.pathname).toBe('/setup');
  });

  it('send signed-out visitors to sign in, remembering where they were going', async () => {
    const {router} = renderApp('/people?q=maya', {user: null});

    expect(await screen.findByRole('heading', {level: 1, name: 'Sign in'})).toBeDefined();
    expect(router.state.location.pathname).toBe('/sign-in');
    expect(router.state.location.search).toEqual({redirect: '/people?q=maya'});
  });

  it('say why when a password change ended the session, on arrival', async () => {
    const {router} = renderApp('/people?q=maya', {
      user: null,
      routes: {'GET /api/v1/auth/session': () => problem(401, 'password_changed')}
    });

    expect(
      await screen.findByText('Your password was changed. Sign in again.')
    ).toBeDefined();
    expect(router.state.location.pathname).toBe('/sign-in');
    expect(router.state.location.search).toEqual({
      redirect: '/people?q=maya',
      reason: 'password_changed'
    });
  });

  it('close setup once it is done', async () => {
    const {router} = renderApp('/setup', {user: null});

    await screen.findByRole('heading', {name: 'Sign in'});
    expect(router.state.location.pathname).toBe('/sign-in');
  });

  it('leave invite links open to visitors', async () => {
    const {router} = renderApp('/invite/abc', {
      user: null,
      routes: {'GET /api/v1/invites/:token/preview': () => problem(404, 'invite_invalid')}
    });

    expect(
      await screen.findByRole('heading', {name: 'This invite link doesn’t work'})
    ).toBeDefined();
    expect(router.state.location.pathname).toBe('/invite/abc');
  });

  it('leave password reset links open to visitors', async () => {
    const {router} = renderApp('/reset/abc', {
      user: null,
      routes: {
        'GET /api/v1/password-resets/:token/preview': () =>
          json({orgName: 'Northwind', email: 'theo@northwind.example', displayName: 'Theo'})
      }
    });

    expect(await screen.findByLabelText('New password')).toBeDefined();
    expect(router.state.location.pathname).toBe('/reset/abc');
  });

  it('open Settings and Admin at their first page', async () => {
    const settings = renderApp('/settings');
    expect(await screen.findByRole('heading', {level: 1, name: 'Edit profile'})).toBeDefined();
    expect(settings.router.state.location.pathname).toBe('/settings/profile');
    settings.unmount();

    const admin = renderApp('/admin');
    expect(await screen.findByRole('heading', {level: 1, name: 'People'})).toBeDefined();
    expect(admin.router.state.location.pathname).toBe('/admin/people');
  });

  it('show the error page when the server cannot say whether setup is done', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    renderApp('/', {
      routes: {'GET /api/v1/setup': () => new Response('Service unavailable', {status: 503})}
    });

    expect(await screen.findByRole('heading', {name: 'Something went wrong'})).toBeDefined();
  });
});

describe('a session ending while in use', () => {
  it('goes to sign in, saying why, when the password was changed elsewhere', async () => {
    const {user, api, router} = renderApp('/groups');
    await screen.findByRole('heading', {level: 1, name: 'Groups'});
    // Changed on another device: every request is now refused, with the reason.
    api.setUser(null);
    api.on('GET /api/v1/users', () => problem(401, 'password_changed'));

    const nav = screen.getByRole('navigation', {name: 'Main'});
    await user.click(within(nav).getByRole('link', {name: 'People'}));

    expect(
      await screen.findByText('Your password was changed. Sign in again.')
    ).toBeDefined();
    expect(router.state.location.pathname).toBe('/sign-in');
    expect(router.state.location.search).toEqual({redirect: '/people', reason: 'password_changed'});
  });

  it('gives no reason when the session simply ended', async () => {
    const {user, api, router} = renderApp('/groups');
    await screen.findByRole('heading', {level: 1, name: 'Groups'});
    api.setUser(null);
    api.on('GET /api/v1/users', () => problem(401, 'unauthorized'));

    const nav = screen.getByRole('navigation', {name: 'Main'});
    await user.click(within(nav).getByRole('link', {name: 'People'}));

    await screen.findByRole('heading', {level: 1, name: 'Sign in'});
    expect(router.state.location.search).toEqual({redirect: '/people'});
    expect(screen.queryByText(/Your password was changed/)).toBeNull();
  });
});
