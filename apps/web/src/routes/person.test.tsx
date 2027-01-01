import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {admin, member, owner, profileOf} from '../test/fixtures';
import {json, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

const profiles = {
  [owner.id]: profileOf(owner, {reports: [admin, member]}),
  [admin.id]: profileOf(admin, {manager: owner}),
  [member.id]: profileOf(member, {manager: owner})
};

function renderPerson(id: string, user = owner) {
  return renderApp(`/people/${id}`, {
    user,
    routes: {
      'GET /api/v1/users/:id': ({params}) =>
        params.id && profiles[params.id] ? json(profiles[params.id]) : problem(404, 'not_found')
    }
  });
}

describe('person page', () => {
  it('shows who they are and how to reach them', async () => {
    renderPerson(member.id);

    expect(await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'})).toBeDefined();
    expect(screen.getByText('Software Engineer · Engineering')).toBeDefined();
    expect(screen.getByRole('link', {name: 'theo@northwind.example'}).getAttribute('href')).toBe(
      'mailto:theo@northwind.example'
    );
    expect(screen.getByText('1 Dec 2026')).toBeDefined();
    await waitFor(() => expect(document.title).toBe('Theo Mensah · Beacon'));
  });

  it('shows their bio as plain text, line breaks kept', async () => {
    renderPerson(owner.id);

    const about = await screen.findByRole('heading', {level: 2, name: 'About'});
    const bio = about.closest('section')?.querySelector('p:last-child');
    expect(bio?.textContent).toBe('Runs operations.\nAsk me about the office move.');
    expect(screen.getByText('Owner')).toBeDefined();
    expect(screen.getByText('she/her')).toBeDefined();
  });

  it('links to their manager and their direct reports', async () => {
    const {user, router} = renderPerson(owner.id);

    const reports = await screen.findByRole('heading', {level: 3, name: 'Direct reports (2)'});
    const list = reports.parentElement?.querySelector('ul');
    expect(list).not.toBeNull();
    const links = within(list as HTMLElement).getAllByRole('link');
    expect(links.map(link => link.textContent)).toEqual(['Priya Raman', 'Theo Mensah']);
    expect(screen.getByText('No manager set.')).toBeDefined();

    await user.click(within(list as HTMLElement).getByRole('link', {name: 'Theo Mensah'}));

    expect(await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'})).toBeDefined();
    expect(router.state.location.pathname).toBe(`/people/${member.id}`);
    await user.click(screen.getByRole('link', {name: 'Maya Lindqvist'}));
    expect(await screen.findByRole('heading', {level: 1, name: 'Maya Lindqvist'})).toBeDefined();
  });

  it('moves focus to the new profile’s heading after following a link', async () => {
    const {user} = renderPerson(member.id);

    await user.click(await screen.findByRole('link', {name: 'Maya Lindqvist'}));

    const heading = await screen.findByRole('heading', {level: 1, name: 'Maya Lindqvist'});
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('offers to edit only your own profile, and your saved posts', async () => {
    renderPerson(owner.id);
    const edit = await screen.findByRole('link', {name: 'Edit profile'});
    expect(edit.getAttribute('href')).toBe('/settings/profile');
    expect(screen.getByRole('link', {name: 'Saved posts'}).getAttribute('href')).toBe('/saved');
  });

  it('has no edit or saved posts link on someone else’s profile', async () => {
    renderPerson(member.id);
    await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'});
    expect(screen.queryByRole('link', {name: 'Edit profile'})).toBeNull();
    expect(screen.queryByRole('link', {name: 'Saved posts'})).toBeNull();
  });

  it('explains when the person is not in the directory', async () => {
    renderPerson('0190a5d2-0000-7000-8000-999999999999');

    expect(
      await screen.findByRole('heading', {level: 1, name: 'This person isn’t in the directory'})
    ).toBeDefined();
    expect(screen.getByRole('link', {name: 'Go to People'}).getAttribute('href')).toBe('/people');
  });

  it('offers to try again when the profile cannot be loaded', async () => {
    // Down for the page load and the automatic retry when the page appears, then back.
    let attempts = 0;
    const {user} = renderApp(`/people/${member.id}`, {
      routes: {
        'GET /api/v1/users/:id': () =>
          ++attempts <= 2 ? new Response('Bad gateway', {status: 502}) : json(profiles[member.id])
      }
    });

    expect(
      await screen.findByRole('heading', {name: 'This profile couldn’t be loaded'})
    ).toBeDefined();
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    expect(await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'})).toBeDefined();
  });
});
