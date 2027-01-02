import {initialsHueFor} from '@beacon/tokens';
import {screen, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {askBeforeSigningOut, type SignOutQuestion} from '../lib/beforeSignOut';
import {member, owner} from '../test/fixtures';
import {json} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

// On phones the Me tab holds what the side navigation and the account menu offer on wide screens,
// as the Me screen does in the mobile app.
describe('Me page', () => {
  it('shows who is signed in', async () => {
    renderApp('/me');

    const main = await screen.findByRole('main');
    expect(within(main).getByRole('heading', {level: 1, name: 'Me'})).toBeDefined();
    expect(within(main).getByText(owner.displayName)).toBeDefined();
    expect(within(main).getByText('Chief Operating Officer')).toBeDefined();
    expect(within(main).getByText(owner.email)).toBeDefined();
  });

  it('links to your profile, your saved posts, editing your profile, People, your signed-in devices and your options', async () => {
    renderApp('/me', {user: member});

    const nav = await screen.findByRole('navigation', {name: 'Your account'});
    const links = within(nav).getAllByRole('link');
    expect(links.map(link => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Profile', `/people/${member.id}`],
      ['Saved', '/saved'],
      ['Edit profile', '/settings/profile'],
      ['People', '/people'],
      ['Signed-in devices', '/settings/security'],
      ['Options', '/settings/options']
    ]);
  });

  it('adds Admin for owners and admins', async () => {
    renderApp('/me', {user: owner});

    const nav = await screen.findByRole('navigation', {name: 'Your account'});
    expect(within(nav).getByRole('link', {name: 'Admin'}).getAttribute('href')).toBe(
      '/admin/people'
    );
  });

  it('adds Reports, with the open count, for group admins and moderators', async () => {
    renderApp('/me', {
      user: member,
      routes: {'GET /api/v1/moderation/overview': () => json({scope: 'groups', openCases: 2})}
    });

    const nav = await screen.findByRole('navigation', {name: 'Your account'});
    const reports = await within(nav).findByRole('link', {name: 'Reports, 2 open'});
    expect(reports.getAttribute('href')).toBe('/moderation');
    expect(within(reports).getByText('2').closest('[aria-hidden="true"]')).not.toBeNull();
    expect(within(nav).queryByRole('link', {name: /Admin/})).toBeNull();
  });

  it('leaves Reports to Admin for owners and admins, with the open count on Admin', async () => {
    renderApp('/me', {
      user: owner,
      routes: {
        'GET /api/v1/moderation/overview': () => json({scope: 'organisation', openCases: 2})
      }
    });

    const nav = await screen.findByRole('navigation', {name: 'Your account'});
    const adminLink = await within(nav).findByRole('link', {name: 'Admin, 2 open reports'});
    expect(adminLink.getAttribute('href')).toBe('/admin/people');
    expect(within(adminLink).getByText('2').closest('[aria-hidden="true"]')).not.toBeNull();
    expect(within(nav).queryByRole('link', {name: /Reports/})).toBeNull();
  });

  it('opens its links inside the app', async () => {
    const {user} = renderApp('/me');

    const nav = await screen.findByRole('navigation', {name: 'Your account'});
    await user.click(within(nav).getByRole('link', {name: 'Edit profile'}));

    expect(await screen.findByRole('heading', {level: 1, name: 'Edit profile'})).toBeDefined();
  });

  it('shows your initials on your own Spectrum colour', async () => {
    renderApp('/me');

    const main = await screen.findByRole('main');
    await within(main).findByText('Maya Lindqvist');
    const circle = main.querySelector('[data-hue]');
    expect(circle?.textContent).toBe('ML');
    expect(circle?.getAttribute('data-hue')).toBe(initialsHueFor(owner.id));
  });

  it('signs out and lands on the sign-in page', async () => {
    const {user, router} = renderApp('/me');

    await user.click(await screen.findByRole('button', {name: 'Sign out'}));

    expect(await screen.findByRole('heading', {level: 1, name: 'Sign in'})).toBeDefined();
    expect(router.state.location.pathname).toBe('/sign-in');
  });

  it('asks first when work on the page is waiting, as the account menu does', async () => {
    let signOutAnyway: (() => void) | null = null;
    const question: SignOutQuestion = signOut => {
      signOutAnyway = signOut;
    };
    const withdraw = askBeforeSigningOut(question);
    try {
      const {user, router} = renderApp('/me');

      await user.click(await screen.findByRole('button', {name: 'Sign out'}));
      expect(signOutAnyway).not.toBeNull();
      expect(router.state.location.pathname).toBe('/me');

      signOutAnyway!();
      expect(await screen.findByRole('heading', {level: 1, name: 'Sign in'})).toBeDefined();
    } finally {
      withdraw();
    }
  });
});

/** What the page element says about its width. */
const pageWidth = () =>
  document.querySelector<HTMLElement>('[data-page-width]')?.dataset.pageWidth;

describe('Me page’s width', () => {
  it('keeps to a form’s width', async () => {
    renderApp('/me');

    await screen.findByRole('heading', {level: 1, name: 'Me'});
    expect(pageWidth()).toBe('form');
  });
});
