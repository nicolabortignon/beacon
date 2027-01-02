import type {ProfileUpdate} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {member} from '../test/fixtures';
import {json, type MockRoutes, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

function renderProfileSettings(routes: MockRoutes = {}) {
  return renderApp('/settings/profile', {user: member, routes});
}

const field = (name: string) => screen.getByRole<HTMLInputElement>('textbox', {name});

describe('profile settings', () => {
  it('starts from your saved details, inside the settings navigation', async () => {
    renderProfileSettings();

    expect(await screen.findByRole('heading', {level: 1, name: 'Edit profile'})).toBeDefined();
    expect(field('Name').value).toBe('Theo Mensah');
    expect(field('Job title').value).toBe('Software Engineer');
    expect(field('Department').value).toBe('Engineering');
    expect(field('Location').value).toBe('');
    const settingsNav = screen.getByRole('navigation', {name: 'Settings'});
    const profileLink = within(settingsNav).getByRole('link', {name: 'Profile'});
    expect(profileLink.getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', {name: 'View your profile'}).getAttribute('href')).toBe(
      `/people/${member.id}`
    );
    await waitFor(() => expect(document.title).toBe('Edit profile · Northwind'));
  });

  it('saves only what changed, sends cleared fields as empty, and updates your name everywhere', async () => {
    const {user, api} = renderProfileSettings({
      'PATCH /api/v1/users/me': ({body}) => json({...member, ...(body as ProfileUpdate)})
    });
    await screen.findByRole('heading', {name: 'Edit profile'});

    await user.clear(field('Name'));
    await user.type(field('Name'), 'Theo A. Mensah');
    await user.clear(field('Department'));
    await user.type(field('Location'), ' Manchester ');
    await user.click(screen.getByRole('button', {name: 'Save changes'}));

    expect(await screen.findByText('Profile saved.')).toBeDefined();
    const [patch] = api.calls('PATCH /api/v1/users/me');
    expect(patch?.body).toEqual({
      displayName: 'Theo A. Mensah',
      department: null,
      location: 'Manchester'
    });
    expect(patch?.headers.get('X-Beacon-Client')).toBe('web');

    await user.click(screen.getByRole('button', {name: 'Account'}));
    const menu = await screen.findByRole('menu');
    expect(await within(menu).findByText('Theo A. Mensah')).toBeDefined();
  });

  it('shows the server’s field errors on their fields and focuses the first', async () => {
    const {user} = renderProfileSettings({
      'PATCH /api/v1/users/me': () =>
        problem(422, 'validation_failed', {
          errors: [
            {field: 'jobTitle', message: 'Keep your job title under 100 characters.'},
            {field: 'bio', message: 'Keep your bio under 1,000 characters.'}
          ]
        })
    });
    await screen.findByRole('heading', {name: 'Edit profile'});

    await user.type(field('Job title'), ' and Tea Lead');
    await user.click(screen.getByRole('button', {name: 'Save changes'}));

    expect(await screen.findByText('Keep your job title under 100 characters.')).toBeDefined();
    expect(screen.getByText('Keep your bio under 1,000 characters.')).toBeDefined();
    await waitFor(() => expect(document.activeElement).toBe(field('Job title')));
  });

  it('still says something when the server rejects a detail the form doesn’t show', async () => {
    const {user} = renderProfileSettings({
      'PATCH /api/v1/users/me': () =>
        problem(422, 'validation_failed', {errors: [{field: 'managerId', message: 'Not allowed.'}]})
    });
    await screen.findByRole('heading', {name: 'Edit profile'});

    await user.type(field('Pronouns'), 'he/him');
    await user.click(screen.getByRole('button', {name: 'Save changes'}));

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Your profile wasn’t saved. Some details weren’t accepted. Check them and try again.'
    );
  });

  it('asks for a name before saving', async () => {
    const {user, api} = renderProfileSettings();
    await screen.findByRole('heading', {name: 'Edit profile'});

    await user.clear(field('Name'));
    await user.click(screen.getByRole('button', {name: 'Save changes'}));

    expect(await screen.findByText('Enter your name.')).toBeDefined();
    expect(api.calls('PATCH /api/v1/users/me')).toHaveLength(0);
  });

  it('says when the profile could not be saved', async () => {
    const {user} = renderProfileSettings({
      'PATCH /api/v1/users/me': () => new Response('Bad gateway', {status: 502})
    });
    await screen.findByRole('heading', {name: 'Edit profile'});

    await user.type(field('Pronouns'), 'he/him');
    await user.click(screen.getByRole('button', {name: 'Save changes'}));

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Your profile wasn’t saved. Beacon ran into a problem.'
    );
  });
});
