import type {User} from '@beacon/core';
import {CLIENT_HEADER} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {THEME_STORAGE_KEY} from '../lib/themePreference';
import {member} from '../test/fixtures';
import {json, type MockRoutes, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

const page = document.documentElement;

/** Saves as the server will once accounts carry a theme (Martin's Menkent contract). */
const savesTheme: MockRoutes = {
  'PATCH /api/v1/users/me': ({body}) => json({...member, ...(body as object)})
};

function renderOptions(routes: MockRoutes = savesTheme, user: User = member) {
  return renderApp('/settings/options', {user, routes});
}

const themeGroup = () => screen.getByRole('radiogroup', {name: 'Theme'});
const themeRadio = (name: string) =>
  within(themeGroup()).getByRole<HTMLInputElement>('radio', {name});

describe('options settings', () => {
  it('offers System, Light and Dark, with System chosen by default, inside the settings navigation', async () => {
    renderOptions();

    expect(await screen.findByRole('heading', {level: 1, name: 'Options'})).toBeDefined();
    expect(
      within(themeGroup())
        .getAllByRole('radio')
        .map(radio => radio.getAttribute('value'))
    ).toEqual(['system', 'light', 'dark']);
    expect(themeRadio('System').checked).toBe(true);
    expect(screen.getByText('System follows your device’s setting.')).toBeDefined();
    const settingsNav = screen.getByRole('navigation', {name: 'Settings'});
    expect(within(settingsNav).getByRole('link', {name: 'Options'}).getAttribute('aria-current')).toBe(
      'page'
    );
    await waitFor(() => expect(document.title).toBe('Options · Beacon'));
  });

  it('starts from the choice cached on this device', async () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    renderOptions();

    await screen.findByRole('heading', {name: 'Options'});
    expect(themeRadio('Light').checked).toBe(true);
  });

  it('applies a choice at once, caches it and saves it on your account', async () => {
    const {user, api} = renderOptions();
    await screen.findByRole('heading', {name: 'Options'});

    await user.click(themeRadio('Dark'));

    expect(page.dataset.colorScheme).toBe('dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    await waitFor(() => expect(api.calls('PATCH /api/v1/users/me')).toHaveLength(1));
    const [patch] = api.calls('PATCH /api/v1/users/me');
    expect(patch?.body).toEqual({theme: 'dark'});
    expect(patch?.headers.get(CLIENT_HEADER)).toBe('web');

    await user.click(themeRadio('System'));
    expect(page.hasAttribute('data-color-scheme')).toBe(false);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  it('goes back to the previous choice and says so when saving fails', async () => {
    const {user} = renderOptions({
      'PATCH /api/v1/users/me': () => problem(422, 'validation_failed')
    });
    await screen.findByRole('heading', {name: 'Options'});

    await user.click(themeRadio('Dark'));

    expect(await screen.findByText('Your theme wasn’t saved. Try again.')).toBeDefined();
    expect(themeRadio('System').checked).toBe(true);
    expect(page.hasAttribute('data-color-scheme')).toBe(false);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  it('takes the theme saved on your account over this device’s', async () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    renderOptions(savesTheme, {...member, theme: 'dark'} as User);

    await screen.findByRole('heading', {name: 'Options'});
    await waitFor(() => expect(themeRadio('Dark').checked).toBe(true));
    expect(page.dataset.colorScheme).toBe('dark');
  });

  it('is in the settings navigation from the other settings pages', async () => {
    const {user} = renderApp('/settings/profile', {user: member});
    const settingsNav = await screen.findByRole('navigation', {name: 'Settings'});

    await user.click(within(settingsNav).getByRole('link', {name: 'Options'}));

    expect(await screen.findByRole('heading', {level: 1, name: 'Options'})).toBeDefined();
  });
});
