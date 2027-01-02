import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {owner} from '../test/fixtures';
import {json, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

const signedOut = {user: null};

async function fillIn(user: ReturnType<typeof renderApp>['user'], email: string, password: string) {
  await user.type(await screen.findByRole('textbox', {name: 'Email'}), email);
  await user.type(screen.getByLabelText('Password'), password);
}

describe('sign-in page', () => {
  it('asks for an email address and a password', async () => {
    renderApp('/sign-in', signedOut);

    expect(await screen.findByRole('heading', {level: 1, name: 'Sign in'})).toBeDefined();
    expect(screen.getByRole('textbox', {name: 'Email'}).getAttribute('type')).toBe('email');
    expect(screen.getByLabelText('Password').getAttribute('type')).toBe('password');
    expect(screen.getByRole('button', {name: 'Sign in'})).toBeDefined();
    expect(await screen.findByText('Welcome back to Northwind.')).toBeDefined();
    await waitFor(() => expect(document.title).toBe('Sign in · Northwind'));
  });

  it('never lets the browser submit the form, which would put the password in the URL', async () => {
    const {user} = renderApp('/sign-in', signedOut);
    const email = await screen.findByRole('textbox', {name: 'Email'});
    const form = email.closest('form');
    let submitEvent: SubmitEvent | undefined;
    form?.addEventListener('submit', event => {
      submitEvent = event;
    });

    await fillIn(user, 'maya@northwind.example', 'correct horse battery staple');
    await user.click(screen.getByRole('button', {name: 'Sign in'}));

    expect(submitEvent?.defaultPrevented).toBe(true);
  });

  it('is shown on its own, in the main landmark, without the app navigation', async () => {
    renderApp('/sign-in', signedOut);

    const main = await screen.findByRole('main');
    expect(within(main).getByRole('heading', {level: 1, name: 'Sign in'})).toBeDefined();
    expect(within(main).getByRole('textbox', {name: 'Email'})).toBeDefined();
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it('signs in with the CSRF header and goes back to the page that asked for it', async () => {
    const {user, api, router} = renderApp('/groups', {
      ...signedOut,
      routes: {
        'POST /api/v1/auth/login': () => {
          api.setUser(owner);
          return json({user: owner});
        }
      }
    });
    await screen.findByRole('heading', {name: 'Sign in'});
    expect(router.state.location.search).toEqual({redirect: '/groups'});

    await fillIn(user, '  maya@northwind.example ', 'correct horse battery staple');
    await user.click(screen.getByRole('button', {name: 'Sign in'}));

    expect(await screen.findByRole('heading', {level: 1, name: 'Groups'})).toBeDefined();
    expect(router.state.location.pathname).toBe('/groups');
    const [login] = api.calls('POST /api/v1/auth/login');
    expect(login?.body).toEqual({
      email: 'maya@northwind.example',
      password: 'correct horse battery staple',
      client: 'web'
    });
    expect(login?.headers.get('X-Beacon-Client')).toBe('web');
  });

  it("forgets the previous person's data when someone signs in", async () => {
    const {user, api, queryClient} = renderApp('/sign-in', {
      ...signedOut,
      routes: {
        'POST /api/v1/auth/login': () => {
          api.setUser(owner);
          return json({user: owner});
        }
      }
    });
    await screen.findByRole('heading', {name: 'Sign in'});
    queryClient.setQueryData(['me', 'sessions'], {items: []});
    queryClient.setQueryData(['invites'], {items: []});

    await fillIn(user, 'maya@northwind.example', 'correct horse battery staple');
    await user.click(screen.getByRole('button', {name: 'Sign in'}));

    await screen.findByRole('heading', {level: 1, name: 'Home'});
    expect(queryClient.getQueryData(['me', 'sessions'])).toBeUndefined();
    expect(queryClient.getQueryData(['invites'])).toBeUndefined();
  });

  it("explains when the browser didn't keep the sign-in cookie", async () => {
    // The login succeeds, but the session cookie never comes back (e.g. a Secure cookie over
    // plain HTTP), so the server still sees nobody.
    const {user, router} = renderApp('/sign-in', {
      ...signedOut,
      routes: {'POST /api/v1/auth/login': () => json({user: owner})}
    });

    await fillIn(user, 'maya@northwind.example', 'correct horse battery staple');
    await user.click(screen.getByRole('button', {name: 'Sign in'}));

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Your browser didn’t keep the sign-in. If this address starts with http: rather than ' +
        'https:, ask your admin to check BEACON_PUBLIC_URL.'
    );
    expect(router.state.location.pathname).toBe('/sign-in');
  });

  it('says only that the email or password is wrong, and keeps what was typed', async () => {
    const {user, router} = renderApp('/sign-in', {
      ...signedOut,
      routes: {'POST /api/v1/auth/login': () => problem(401, 'invalid_credentials')}
    });

    await fillIn(user, 'maya@northwind.example', 'not my password at all');
    await user.click(screen.getByRole('button', {name: 'Sign in'}));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Your email address or password is incorrect.');
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(router.state.location.pathname).toBe('/sign-in');
    expect(screen.getByRole<HTMLInputElement>('textbox', {name: 'Email'}).value).toBe(
      'maya@northwind.example'
    );
  });

  it('says when to try again after too many attempts', async () => {
    const {user} = renderApp('/sign-in', {
      ...signedOut,
      routes: {
        'POST /api/v1/auth/login': () =>
          problem(429, 'rate_limited', {}, {'Retry-After': '45'})
      }
    });

    await fillIn(user, 'maya@northwind.example', 'correct horse battery staple');
    await user.click(screen.getByRole('button', {name: 'Sign in'}));

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Too many sign-in attempts. Try again in 45 seconds.'
    );
  });

  it('says when the server cannot be reached', async () => {
    const {user, api} = renderApp('/sign-in', signedOut);
    await screen.findByRole('heading', {name: 'Sign in'});
    api.on('POST /api/v1/auth/login', () => {
      throw new TypeError('Failed to fetch');
    });

    await fillIn(user, 'maya@northwind.example', 'correct horse battery staple');
    await user.click(screen.getByRole('button', {name: 'Sign in'}));

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Beacon couldn’t be reached.'
    );
  });

  it('asks for the missing details before sending anything', async () => {
    const {user, api} = renderApp('/sign-in', signedOut);

    await user.click(await screen.findByRole('button', {name: 'Sign in'}));

    expect(await screen.findByText('Enter an email address.')).toBeDefined();
    expect(screen.getByText('Enter your password.')).toBeDefined();
    expect(api.calls('POST /api/v1/auth/login')).toHaveLength(0);
  });

  it('sends someone who is already signed in straight on', async () => {
    const {router} = renderApp('/sign-in');

    expect(await screen.findByRole('heading', {level: 1, name: 'Home'})).toBeDefined();
    expect(router.state.location.pathname).toBe('/');
  });

  it('offers help with a forgotten password, collapsed until asked, sending nothing', async () => {
    const {user, api} = renderApp('/sign-in', signedOut);
    const toggle = await screen.findByRole('button', {name: 'Forgot your password?'});
    const panel = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(panel?.hidden).toBe(true);
    // A heading under the page's, so it can be found by heading too.
    expect(screen.getByRole('heading', {level: 2, name: 'Forgot your password?'})).toBeDefined();
    const requests = api.requests.length;

    await user.click(toggle);

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(panel?.hidden).toBe(false);
    expect(panel?.textContent).toBe(
      'Ask an admin in your organisation for a password reset link.'
    );
    expect(api.requests.length).toBe(requests);
  });

  it('says the password was changed when that ended the session', async () => {
    renderApp('/sign-in?reason=password_changed', signedOut);

    const notice = await screen.findByRole('alert');
    expect(notice.textContent).toContain('Your password was changed. Sign in again.');
    expect(screen.getByRole('heading', {level: 1, name: 'Sign in'})).toBeDefined();
  });

  it('says nothing about passwords otherwise', async () => {
    renderApp('/sign-in?reason=something_else', signedOut);

    await screen.findByRole('heading', {level: 1, name: 'Sign in'});
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/Your password was changed/)).toBeNull();
  });

  it('never sends people to another site after signing in', async () => {
    const {user, api, router} = renderApp('/sign-in?redirect=%2F%2Fevil.example%2Fphish', {
      ...signedOut,
      routes: {
        'POST /api/v1/auth/login': () => {
          api.setUser(owner);
          return json({user: owner});
        }
      }
    });

    await fillIn(user, 'maya@northwind.example', 'correct horse battery staple');
    await user.click(screen.getByRole('button', {name: 'Sign in'}));

    expect(await screen.findByRole('heading', {level: 1, name: 'Home'})).toBeDefined();
    expect(router.state.location.href).toBe('/');
  });
});
