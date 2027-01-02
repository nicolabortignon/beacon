import type {User} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {member, owner} from '../test/fixtures';
import {json, type MockRoutes, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

const TOKEN = 'reset-token-123';
const PASSWORD = 'quiet harbour lantern';
const BAD_LINK = 'This link has expired or was already used. Ask an admin for a new one.';

function renderReset(routes: MockRoutes = {}, {user = null}: {user?: User | null} = {}) {
  return renderApp(`/reset/${TOKEN}`, {
    user,
    routes: {
      'GET /api/v1/password-resets/:token/preview': ({params}) =>
        params.token === TOKEN
          ? json({
              orgName: 'Northwind',
              email: 'theo@northwind.example',
              displayName: 'Theo Mensah'
            })
          : problem(404, 'reset_link_invalid'),
      ...routes
    }
  });
}

type Rendered = ReturnType<typeof renderApp>;

/** A server where completing the reset signs Theo in, as the real one does. */
function signsIn(api: () => Rendered['api']): MockRoutes {
  return {
    'POST /api/v1/password-resets/:token/complete': () => {
      api().setUser(member);
      return json({user: member});
    }
  };
}

async function resetPassword(
  user: Rendered['user'],
  {password = PASSWORD, confirmation = password}: {password?: string; confirmation?: string} = {}
) {
  await user.type(await screen.findByLabelText('New password'), password);
  await user.type(screen.getByLabelText('Confirm new password'), confirmation);
  await user.click(screen.getByRole('button', {name: 'Reset password'}));
}

describe('password reset page', () => {
  it('shows whose account it is, then sets the new password and signs in', async () => {
    const rendered: Rendered = renderReset(signsIn(() => rendered.api));
    const {user, api, router} = rendered;

    expect(
      await screen.findByRole('heading', {level: 1, name: 'Reset your password'})
    ).toBeDefined();
    expect(
      screen.getByText('For Theo Mensah (theo@northwind.example) at Northwind.')
    ).toBeDefined();
    await waitFor(() => expect(document.title).toBe('Reset password · Northwind'));
    // Filed by password managers under the right account.
    const email = screen.getByRole<HTMLInputElement>('textbox', {name: 'Email'});
    expect(email.value).toBe('theo@northwind.example');
    expect(email.readOnly).toBe(true);
    expect(email.getAttribute('autocomplete')).toBe('username');
    expect(screen.getByLabelText('New password').getAttribute('autocomplete')).toBe(
      'new-password'
    );
    expect(screen.getByLabelText('Confirm new password').getAttribute('autocomplete')).toBe(
      'new-password'
    );
    expect(
      screen.getByText(
        'Use at least 12 characters. Avoid common passwords, your name, your email address and ' +
          'your organisation’s name.'
      )
    ).toBeDefined();

    await resetPassword(user);

    expect(await screen.findByRole('heading', {level: 1, name: 'Home'})).toBeDefined();
    expect(router.state.location.pathname).toBe('/');
    const [completion] = api.calls('POST /api/v1/password-resets/:token/complete');
    expect(completion?.path).toBe(`/api/v1/password-resets/${TOKEN}/complete`);
    expect(completion?.body).toEqual({newPassword: PASSWORD, client: 'web'});
    expect(completion?.headers.get('X-Beacon-Client')).toBe('web');
    expect(await screen.findByText('Your password was reset.')).toBeDefined();
  });

  it('starts the new session without anything cached for someone else', async () => {
    const rendered: Rendered = renderReset(signsIn(() => rendered.api));
    const {user, queryClient} = rendered;
    await screen.findByRole('heading', {name: 'Reset your password'});
    queryClient.setQueryData(['me', 'sessions'], {items: []});

    await resetPassword(user);

    await screen.findByRole('heading', {level: 1, name: 'Home'});
    expect(queryClient.getQueryData(['me', 'sessions'])).toBeUndefined();
  });

  it('forgets the used link’s preview once the password is reset', async () => {
    const rendered: Rendered = renderReset(signsIn(() => rendered.api));
    const {user, queryClient} = rendered;
    await screen.findByRole('heading', {name: 'Reset your password'});
    expect(queryClient.getQueryData(['reset', TOKEN])).toBeDefined();

    await resetPassword(user);

    await screen.findByRole('heading', {level: 1, name: 'Home'});
    expect(queryClient.getQueryData(['reset', TOKEN])).toBeUndefined();
  });

  it('catches a confirmation that doesn’t match without asking the server', async () => {
    const {user, api} = renderReset();

    await resetPassword(user, {confirmation: 'quiet harbour lanterns'});

    expect(await screen.findByText('The passwords don’t match.')).toBeDefined();
    expect(api.calls('POST /api/v1/password-resets/:token/complete')).toHaveLength(0);
  });

  it('refuses a password that is the email address before sending it', async () => {
    const {user, api} = renderReset();

    await resetPassword(user, {password: 'theo@northwind.example'});

    expect(
      await screen.findByText('Don’t use your email address as your password.')
    ).toBeDefined();
    expect(api.calls('POST /api/v1/password-resets/:token/complete')).toHaveLength(0);
  });

  it('puts a password the server finds too easy to guess on its field', async () => {
    const reason = 'Choose a password that isn’t based on your name.';
    const {user} = renderReset({
      'POST /api/v1/password-resets/:token/complete': () =>
        problem(422, 'weak_password', {
          detail: reason,
          errors: [{field: 'newPassword', message: reason}]
        })
    });

    await resetPassword(user);

    expect(await screen.findByText(reason)).toBeDefined();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText('New password'))
    );
  });

  it('explains a link that has expired or was used, with a way to sign in', async () => {
    renderApp('/reset/wrong-token', {
      user: null,
      routes: {
        'GET /api/v1/password-resets/:token/preview': () => problem(404, 'reset_link_invalid')
      }
    });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(BAD_LINK);
    expect(within(alert).getByRole('link', {name: 'Go to sign in'}).getAttribute('href')).toBe(
      '/sign-in'
    );
    expect(screen.getByRole('heading', {level: 1, name: 'Reset your password'})).toBeDefined();
    expect(screen.queryByLabelText('New password')).toBeNull();
  });

  it('says the same when the link stops working before it is used, and focuses it', async () => {
    const {user} = renderReset({
      'POST /api/v1/password-resets/:token/complete': () => problem(404, 'reset_link_invalid')
    });

    await resetPassword(user);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(BAD_LINK);
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(screen.queryByLabelText('New password')).toBeNull();
  });

  it('says when to try again after too many attempts, and focuses the message', async () => {
    const {user} = renderReset({
      'POST /api/v1/password-resets/:token/complete': () =>
        problem(429, 'rate_limited', {}, {'Retry-After': '45'})
    });

    await resetPassword(user);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Too many attempts. Try again in 45 seconds.');
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(screen.getByLabelText('New password')).toHaveProperty('value', PASSWORD);
  });

  it("explains when the browser didn't keep the sign-in cookie", async () => {
    // The reset works, but the session cookie never comes back, so the server still sees nobody.
    const {user, router} = renderReset({
      'POST /api/v1/password-resets/:token/complete': () => json({user: member})
    });

    await resetPassword(user);

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Your browser didn’t keep the sign-in.'
    );
    expect(router.state.location.pathname).toBe(`/reset/${TOKEN}`);
  });

  it('says who is signed in, and offers to sign out before resetting', async () => {
    const {user, api, router} = renderReset({}, {user: owner});

    expect(
      await screen.findByRole('heading', {level: 1, name: 'Reset your password'})
    ).toBeDefined();
    expect(
      screen.getByText(
        'You’re signed in as Maya Lindqvist (maya@northwind.example). To reset the password ' +
          'for theo@northwind.example, sign out first.'
      )
    ).toBeDefined();
    expect(screen.queryByLabelText('New password')).toBeNull();
    expect(screen.getByRole('link', {name: 'Go to Beacon'}).getAttribute('href')).toBe('/');

    await user.click(screen.getByRole('button', {name: 'Sign out and continue'}));

    expect(await screen.findByLabelText('New password')).toBeDefined();
    expect(api.calls('POST /api/v1/auth/logout')).toHaveLength(1);
    expect(router.state.location.pathname).toBe(`/reset/${TOKEN}`);
  });

  it('offers to try again when the link cannot be loaded', async () => {
    let attempts = 0;
    const {user} = renderReset({
      'GET /api/v1/password-resets/:token/preview': () =>
        ++attempts === 1
          ? new Response('Bad gateway', {status: 502})
          : json({orgName: 'Northwind', email: 'theo@northwind.example', displayName: 'Theo'})
    });

    expect(
      await screen.findByRole('heading', {name: 'This link couldn’t be loaded'})
    ).toBeDefined();
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    expect(await screen.findByRole('heading', {name: 'Reset your password'})).toBeDefined();
  });
});
