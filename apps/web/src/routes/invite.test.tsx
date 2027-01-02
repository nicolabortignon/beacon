import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import type {User} from '@beacon/core';
import {member, owner} from '../test/fixtures';
import {json, type MockRoutes, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

const TOKEN = 'invite-token-123';
const PASSWORD = 'quiet harbour lantern';

function renderInvite(routes: MockRoutes = {}, {user = null}: {user?: User | null} = {}) {
  return renderApp(`/invite/${TOKEN}`, {
    user,
    routes: {
      'GET /api/v1/invites/:token/preview': ({params}) =>
        params.token === TOKEN
          ? json({orgName: 'Northwind', email: 'theo@northwind.example', displayName: null})
          : problem(404, 'invite_invalid'),
      ...routes
    }
  });
}

type UserEvents = ReturnType<typeof renderApp>['user'];

async function accept(user: UserEvents, password = PASSWORD) {
  await user.type(await screen.findByRole('textbox', {name: 'Full name'}), 'Theo Mensah');
  await user.type(screen.getByLabelText('Password'), password);
  await user.click(screen.getByRole('button', {name: 'Join Northwind'}));
}

describe('invite page', () => {
  it('suggests the name they were invited with, which they can change', async () => {
    const {user, api} = renderInvite({
      'GET /api/v1/invites/:token/preview': () =>
        json({orgName: 'Northwind', email: 'theo@northwind.example', displayName: 'Theo M'}),
      'POST /api/v1/invites/:token/accept': () => {
        api.setUser(member);
        return json({user: member}, {status: 201});
      }
    });

    const name = await screen.findByRole<HTMLInputElement>('textbox', {name: 'Full name'});
    expect(name.value).toBe('Theo M');
    await user.clear(name);
    await accept(user);

    await waitFor(() =>
      expect(api.calls('POST /api/v1/invites/:token/accept')[0]?.body).toMatchObject({
        displayName: 'Theo Mensah'
      })
    );
  });

  it('shows who the invite is for, then creates the account and signs in', async () => {
    const {user, api, router} = renderInvite({
      'POST /api/v1/invites/:token/accept': () => {
        api.setUser(member);
        return json({user: member}, {status: 201});
      }
    });

    expect(await screen.findByRole('heading', {level: 1, name: 'Join Northwind'})).toBeDefined();
    await waitFor(() => expect(document.title).toBe('Join · Northwind'));
    const email = screen.getByRole<HTMLInputElement>('textbox', {name: 'Email'});
    expect(email.value).toBe('theo@northwind.example');
    expect(email.readOnly).toBe(true);
    expect(screen.getByText(/Use at least 12 characters/)).toBeDefined();

    await accept(user);

    expect(await screen.findByRole('heading', {level: 1, name: 'Home'})).toBeDefined();
    expect(router.state.location.pathname).toBe('/');
    const [acceptance] = api.calls('POST /api/v1/invites/:token/accept');
    expect(acceptance?.path).toBe(`/api/v1/invites/${TOKEN}/accept`);
    expect(acceptance?.body).toEqual({
      displayName: 'Theo Mensah',
      password: PASSWORD,
      client: 'web'
    });
    expect(acceptance?.headers.get('X-Beacon-Client')).toBe('web');
    expect(await screen.findByText('Welcome to Northwind.')).toBeDefined();
  });

  it('starts the new session without anything cached for someone else', async () => {
    const {user, api, queryClient} = renderInvite({
      'POST /api/v1/invites/:token/accept': () => {
        api.setUser(member);
        return json({user: member}, {status: 201});
      }
    });
    await screen.findByRole('heading', {name: 'Join Northwind'});
    queryClient.setQueryData(['me', 'sessions'], {items: []});

    await accept(user);

    await screen.findByRole('heading', {level: 1, name: 'Home'});
    expect(queryClient.getQueryData(['me', 'sessions'])).toBeUndefined();
  });

  it('says who is signed in, and offers to sign out before accepting', async () => {
    const {user, api, router} = renderInvite({}, {user: owner});

    expect(await screen.findByRole('heading', {level: 1, name: 'Join Northwind'})).toBeDefined();
    expect(
      screen.getByText(
        'You’re signed in as Maya Lindqvist (maya@northwind.example). To accept this invite for ' +
          'theo@northwind.example, sign out first.'
      )
    ).toBeDefined();
    expect(screen.queryByRole('textbox', {name: 'Full name'})).toBeNull();
    expect(screen.getByRole('link', {name: 'Go to Beacon'}).getAttribute('href')).toBe('/');

    await user.click(screen.getByRole('button', {name: 'Sign out and continue'}));

    expect(await screen.findByRole('textbox', {name: 'Full name'})).toBeDefined();
    expect(api.calls('POST /api/v1/auth/logout')).toHaveLength(1);
    expect(router.state.location.pathname).toBe(`/invite/${TOKEN}`);
  });

  it('carries on when the session had already ended before signing out', async () => {
    const {user, router} = renderInvite(
      {'POST /api/v1/auth/logout': () => problem(401, 'unauthorized')},
      {user: owner}
    );

    await user.click(await screen.findByRole('button', {name: 'Sign out and continue'}));

    expect(await screen.findByRole('textbox', {name: 'Full name'})).toBeDefined();
    expect(router.state.location.pathname).toBe(`/invite/${TOKEN}`);
  });

  it('explains an invite link that does not work', async () => {
    renderApp('/invite/wrong-token', {
      user: null,
      routes: {'GET /api/v1/invites/:token/preview': () => problem(404, 'invite_invalid')}
    });

    expect(
      await screen.findByRole('heading', {level: 1, name: 'This invite link doesn’t work'})
    ).toBeDefined();
    expect(screen.getByRole('link', {name: 'Go to sign in'}).getAttribute('href')).toBe('/sign-in');
    await waitFor(() => expect(document.title).toBe('Invite · Northwind'));
  });

  it('explains an expired invite', async () => {
    renderInvite({'GET /api/v1/invites/:token/preview': () => problem(410, 'invite_expired')});

    expect(
      await screen.findByRole('heading', {level: 1, name: 'This invite has expired'})
    ).toBeDefined();
    expect(screen.getByText(/Invites last 7 days/)).toBeDefined();
  });

  it('switches to the expired message if the invite expires before it is accepted', async () => {
    const {user} = renderInvite({
      'POST /api/v1/invites/:token/accept': () => problem(410, 'invite_expired')
    });

    await accept(user);

    expect(await screen.findByRole('heading', {name: 'This invite has expired'})).toBeDefined();
  });

  it('marks the password when the server finds it too easy to guess', async () => {
    const {user} = renderInvite({
      'POST /api/v1/invites/:token/accept': () => problem(422, 'weak_password')
    });

    await accept(user);

    expect(await screen.findByText(/This password is too easy to guess/)).toBeDefined();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Password')));
  });

  it('says what the server found wrong with the password', async () => {
    const reason =
      "Choose a password that isn't based on your name, your email address or your " +
      "organisation's name.";
    const {user} = renderInvite({
      'POST /api/v1/invites/:token/accept': () =>
        problem(422, 'weak_password', {
          detail: reason,
          errors: [{field: 'password', message: reason}]
        })
    });

    await accept(user);

    expect(await screen.findByText(reason)).toBeDefined();
    expect(screen.queryByText(/too easy to guess/)).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Password')));
  });

  it('shows the password rules, names and the organisation included', async () => {
    renderInvite();

    expect(
      await screen.findByText(
        'Use at least 12 characters. Avoid common passwords, your name, your email address and ' +
          'your organisation’s name.'
      )
    ).toBeDefined();
  });

  it('explains when the email address already has an account', async () => {
    const {user} = renderInvite({
      'POST /api/v1/invites/:token/accept': () => problem(409, 'email_taken')
    });

    await accept(user);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(
      'There’s already an account for theo@northwind.example. Sign in with it instead.'
    );
    expect(within(alert).getByRole('link', {name: 'Go to sign in'}).getAttribute('href')).toBe(
      '/sign-in'
    );
  });

  it('still says something when the server rejects a detail the form doesn’t show', async () => {
    const {user} = renderInvite({
      'POST /api/v1/invites/:token/accept': () =>
        problem(422, 'validation_failed', {errors: [{field: 'client', message: 'Unknown client.'}]})
    });

    await accept(user);

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Some details weren’t accepted. Check them and try again.'
    );
  });

  it('refuses a password that is the email address before sending it', async () => {
    const {user, api} = renderInvite();

    await accept(user, 'theo@northwind.example');

    expect(
      await screen.findByText('Don’t use your email address as your password.')
    ).toBeDefined();
    expect(api.calls('POST /api/v1/invites/:token/accept')).toHaveLength(0);
  });

  it('offers to try again when the invite cannot be loaded', async () => {
    let attempts = 0;
    const {user} = renderInvite({
      'GET /api/v1/invites/:token/preview': () =>
        ++attempts === 1
          ? new Response('Bad gateway', {status: 502})
          : json({orgName: 'Northwind', email: 'theo@northwind.example', displayName: null})
    });

    expect(
      await screen.findByRole('heading', {name: 'This invite couldn’t be loaded'})
    ).toBeDefined();
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    expect(await screen.findByRole('heading', {name: 'Join Northwind'})).toBeDefined();
  });
});
