import {screen, waitFor} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {owner} from '../test/fixtures';
import {json, type MockRoutes, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

const PASSWORD = 'lighthouse keeper 1873';

function renderSetup(routes: MockRoutes = {}) {
  return renderApp('/setup', {needsSetup: true, user: null, routes});
}

type User = ReturnType<typeof renderApp>['user'];

async function completeSteps(user: User, {password = PASSWORD} = {}) {
  await user.type(await screen.findByRole('textbox', {name: 'Setup token'}), ' token-from-log ');
  await user.click(screen.getByRole('button', {name: 'Continue'}));
  await user.type(await screen.findByRole('textbox', {name: 'Organisation name'}), 'Northwind');
  await user.click(screen.getByRole('button', {name: 'Continue'}));
  await user.type(await screen.findByRole('textbox', {name: 'Full name'}), 'Maya Lindqvist');
  await user.type(screen.getByRole('textbox', {name: 'Work email'}), 'maya@northwind.example');
  await user.type(screen.getByLabelText('Password'), password);
  await user.click(screen.getByRole('button', {name: 'Create organisation'}));
}

describe('setup wizard', () => {
  it('creates the organisation and its owner, then opens Beacon', async () => {
    const {user, api, router} = renderSetup({
      'POST /api/v1/setup': () => {
        api.setUser(owner);
        return json({user: owner}, {status: 201});
      }
    });
    expect(await screen.findByRole('heading', {level: 1, name: 'Set up Beacon'})).toBeDefined();
    expect(screen.getByText('Step 1 of 3')).toBeDefined();

    await completeSteps(user);

    expect(await screen.findByRole('heading', {level: 1, name: 'Home'})).toBeDefined();
    expect(router.state.location.pathname).toBe('/');
    const [setup] = api.calls('POST /api/v1/setup');
    expect(setup?.body).toEqual({
      setupToken: 'token-from-log',
      orgName: 'Northwind',
      owner: {displayName: 'Maya Lindqvist', email: 'maya@northwind.example', password: PASSWORD},
      client: 'web'
    });
    expect(setup?.headers.get('X-Beacon-Client')).toBe('web');
    expect(
      await screen.findByText('Northwind is ready. Invite your colleagues from Admin.')
    ).toBeDefined();
  });

  it('starts the new session without anything cached for someone else', async () => {
    const {user, api, queryClient} = renderSetup({
      'POST /api/v1/setup': () => {
        api.setUser(owner);
        return json({user: owner}, {status: 201});
      }
    });
    await screen.findByRole('heading', {name: 'Set up Beacon'});
    queryClient.setQueryData(['users', 'directory', ''], {pages: [], pageParams: []});

    await completeSteps(user);

    await screen.findByRole('heading', {level: 1, name: 'Home'});
    expect(queryClient.getQueryData(['users', 'directory', ''])).toBeUndefined();
  });

  it("moves focus to each step's heading, and Back keeps what was typed", async () => {
    const {user} = renderSetup();
    await user.type(await screen.findByRole('textbox', {name: 'Setup token'}), 'token-from-log');
    await user.click(screen.getByRole('button', {name: 'Continue'}));

    // The focused heading names the step too, so screen readers say where you are.
    const step2 = await screen.findByRole('heading', {
      level: 2,
      name: 'Step 2 of 3 Name your organisation'
    });
    await waitFor(() => expect(document.activeElement).toBe(step2));

    await user.click(screen.getByRole('button', {name: 'Back'}));

    const token = await screen.findByRole<HTMLInputElement>('textbox', {name: 'Setup token'});
    expect(token.value).toBe('token-from-log');
  });

  it('shows the password rules before anything is typed', async () => {
    const {user} = renderSetup();
    await user.type(await screen.findByRole('textbox', {name: 'Setup token'}), 'token');
    await user.click(screen.getByRole('button', {name: 'Continue'}));
    await user.type(await screen.findByRole('textbox', {name: 'Organisation name'}), 'Northwind');
    await user.click(screen.getByRole('button', {name: 'Continue'}));

    const password = await screen.findByLabelText('Password');
    expect(password.getAttribute('autocomplete')).toBe('new-password');
    expect(
      screen.getByText(
        'Use at least 12 characters. Avoid common passwords, your name, your email address and ' +
          'your organisation’s name.'
      )
    ).toBeDefined();
  });

  it('checks each step before moving on', async () => {
    const {user, api} = renderSetup();

    await user.click(await screen.findByRole('button', {name: 'Continue'}));

    expect(await screen.findByText('Enter the setup token from the server log.')).toBeDefined();
    expect(screen.getByText('Step 1 of 3')).toBeDefined();
    expect(api.calls('POST /api/v1/setup')).toHaveLength(0);
  });

  it('refuses a short password before sending it', async () => {
    const {user, api} = renderSetup();

    await completeSteps(user, {password: 'too short'});

    expect(await screen.findByText('Use at least 12 characters.')).toBeDefined();
    expect(api.calls('POST /api/v1/setup')).toHaveLength(0);
  });

  it('goes back to the token step when the server rejects the token', async () => {
    const {user} = renderSetup({'POST /api/v1/setup': () => problem(403, 'invalid_setup_token')});

    await completeSteps(user);

    const token = await screen.findByRole('textbox', {name: 'Setup token'});
    expect(
      await screen.findByText(
        'This setup token isn’t right. Copy it again from the server log, or print a new one.'
      )
    ).toBeDefined();
    await waitFor(() => expect(document.activeElement).toBe(token));
  });

  it('marks the password when the server finds it too easy to guess', async () => {
    const {user} = renderSetup({'POST /api/v1/setup': () => problem(422, 'weak_password')});

    await completeSteps(user);

    expect(
      await screen.findByText(
        'This password is too easy to guess. Try a longer phrase that isn’t your email address.'
      )
    ).toBeDefined();
    expect(screen.getByText('Step 3 of 3')).toBeDefined();
  });

  it('says what the server found wrong with the password', async () => {
    const reason =
      "Choose a password that isn't based on your name, your email address or your " +
      "organisation's name.";
    const {user} = renderSetup({
      'POST /api/v1/setup': () =>
        problem(422, 'weak_password', {
          detail: reason,
          errors: [{field: 'owner.password', message: reason}]
        })
    });

    await completeSteps(user);

    expect(await screen.findByText(reason)).toBeDefined();
    expect(screen.queryByText(/too easy to guess/)).toBeNull();
    expect(screen.getByText('Step 3 of 3')).toBeDefined();
  });

  it('shows field errors from the server on their step', async () => {
    const {user} = renderSetup({
      'POST /api/v1/setup': () =>
        problem(422, 'validation_failed', {
          errors: [{field: 'orgName', message: 'Keep the name under 100 characters.'}]
        })
    });

    await completeSteps(user);

    expect(await screen.findByText('Keep the name under 100 characters.')).toBeDefined();
    expect(screen.getByText('Step 2 of 3')).toBeDefined();
  });

  it('says so when someone else finished setup first', async () => {
    const {user} = renderSetup({'POST /api/v1/setup': () => problem(409, 'setup_completed')});

    await completeSteps(user);

    expect(
      await screen.findByRole('heading', {level: 1, name: 'Beacon is already set up'})
    ).toBeDefined();
    expect(screen.getByRole('link', {name: 'Go to sign in'}).getAttribute('href')).toBe('/sign-in');
  });

  it('says when to try again after too many attempts', async () => {
    const {user} = renderSetup({
      'POST /api/v1/setup': () => problem(429, 'rate_limited', {}, {'Retry-After': '120'})
    });

    await completeSteps(user);

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Too many attempts. Try again in 2 minutes.'
    );
  });
});
