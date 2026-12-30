import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {renderApp} from '../test/renderApp';

describe('sign-in page', () => {
  it('asks for an email address and a password', async () => {
    renderApp('/sign-in');

    expect(await screen.findByRole('heading', {level: 1, name: 'Sign in'})).toBeDefined();
    expect(screen.getByRole('textbox', {name: 'Email'}).getAttribute('type')).toBe('email');
    expect(screen.getByLabelText('Password').getAttribute('type')).toBe('password');
    expect(screen.getByRole('button', {name: 'Sign in'})).toBeDefined();
    await waitFor(() => expect(document.title).toBe('Sign in · Beacon'));
  });

  it('never lets the browser submit the form, which would put the password in the URL', async () => {
    const {user} = renderApp('/sign-in');
    const email = await screen.findByRole('textbox', {name: 'Email'});
    const form = email.closest('form');
    let submitEvent: SubmitEvent | undefined;
    form?.addEventListener('submit', event => {
      submitEvent = event;
    });

    await user.type(email, 'ada@example.com');
    await user.type(screen.getByLabelText('Password'), 'correct horse battery staple');
    await user.click(screen.getByRole('button', {name: 'Sign in'}));

    expect(submitEvent?.defaultPrevented).toBe(true);
  });

  it('is shown on its own, without the app navigation', async () => {
    renderApp('/sign-in');

    await screen.findByRole('heading', {name: 'Sign in'});
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it('puts the form in the main landmark', async () => {
    renderApp('/sign-in');

    const main = await screen.findByRole('main');
    expect(within(main).getByRole('heading', {level: 1, name: 'Sign in'})).toBeDefined();
    expect(within(main).getByRole('textbox', {name: 'Email'})).toBeDefined();
  });
});
