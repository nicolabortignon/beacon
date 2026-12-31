import {act, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {member, owner} from '../test/fixtures';
import {problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

const SECTIONS = ['Home', 'Groups', 'Chat', 'People', 'Admin'];

describe('AppShell', () => {
  it('lists every section in the main navigation', async () => {
    renderApp('/');

    const nav = await screen.findByRole('navigation', {name: 'Main'});
    for (const name of SECTIONS) {
      expect(within(nav).getByRole('link', {name})).toBeDefined();
    }
  });

  it('marks only the current section as the current page', async () => {
    renderApp('/chat');

    const nav = await screen.findByRole('navigation', {name: 'Main'});
    expect(within(nav).getByRole('link', {name: 'Chat'}).getAttribute('aria-current')).toBe('page');
    expect(within(nav).getByRole('link', {name: 'Home'}).getAttribute('aria-current')).toBeNull();
  });

  it('has a search field labelled "Search Beacon" in a search landmark', async () => {
    renderApp('/');

    const searchbox = await screen.findByRole('searchbox', {name: 'Search Beacon'});
    // <search> is the search landmark; Testing Library's role table doesn't map it yet.
    expect(searchbox.closest('search')).not.toBeNull();
  });

  it('renders the current page inside the main landmark', async () => {
    renderApp('/');

    const main = await screen.findByRole('main');
    expect(within(main).getByRole('heading', {name: 'Your feed is on its way'})).toBeDefined();
  });

  it("starts the tab order with a link that skips to the page's heading", async () => {
    const {user} = renderApp('/');
    const heading = await screen.findByRole('heading', {level: 1, name: 'Your feed is on its way'});

    await user.tab();

    const skipLink = screen.getByRole('link', {name: 'Skip to content'});
    expect(document.activeElement).toBe(skipLink);
    expect(skipLink.getAttribute('href')).toBe(`#${heading.id}`);
    expect(heading.getAttribute('tabindex')).toBe('-1');
  });

  it("moves focus to the new page's heading after navigating, but not on the first load", async () => {
    const {user} = renderApp('/');
    const home = await screen.findByRole('heading', {level: 1, name: 'Your feed is on its way'});
    expect(document.activeElement).not.toBe(home);

    const nav = screen.getByRole('navigation', {name: 'Main'});
    await user.click(within(nav).getByRole('link', {name: 'Groups'}));

    const groups = await screen.findByRole('heading', {level: 1, name: 'Groups are on their way'});
    await waitFor(() => expect(document.activeElement).toBe(groups));
  });

  it('shows the running server version in the page footer, outside the main content', async () => {
    renderApp('/');

    const footer = await screen.findByRole('contentinfo');
    expect(footer.textContent).toBe('Beacon 0.0.2 · dev');
  });

  it("opens the account menu with the person's name, Profile, Settings and Sign out", async () => {
    const {user} = renderApp('/');

    await user.click(await screen.findByRole('button', {name: 'Account'}));

    const menu = await screen.findByRole('menu');
    expect(within(menu).getByText('Maya Lindqvist')).toBeDefined();
    expect(within(menu).getByText('maya@northwind.example')).toBeDefined();
    expect(within(menu).getByRole('menuitem', {name: 'Profile'}).getAttribute('href')).toBe(
      `/people/${owner.id}`
    );
    expect(within(menu).getByRole('menuitem', {name: 'Settings'}).getAttribute('href')).toBe(
      '/settings/profile'
    );
    expect(within(menu).getByRole('menuitem', {name: 'Sign out'})).toBeDefined();
  });

  it('signs out from the account menu and lands on the sign-in page', async () => {
    const {user, api, router} = renderApp('/groups');

    await user.click(await screen.findByRole('button', {name: 'Account'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Sign out'}));

    expect(await screen.findByRole('heading', {level: 1, name: 'Sign in'})).toBeDefined();
    expect(router.state.location.pathname).toBe('/sign-in');
    const [logout] = api.calls('POST /api/v1/auth/logout');
    expect(logout?.headers.get('X-Beacon-Client')).toBe('web');
    expect(await screen.findByText('You’ve signed out.')).toBeDefined();
  });

  it('shows Admin only to owners and admins', async () => {
    renderApp('/', {user: member});

    const nav = await screen.findByRole('navigation', {name: 'Main'});
    expect(within(nav).getByRole('link', {name: 'People'})).toBeDefined();
    expect(within(nav).queryByRole('link', {name: 'Admin'})).toBeNull();
  });

  it('goes to the sign-in page, and back afterwards, when the session ends while in use', async () => {
    const {user, api, router} = renderApp('/groups');
    await screen.findByRole('heading', {name: 'Groups are on their way'});
    // Revoked from another device: every request is now refused.
    api.setUser(null);
    api.on('GET /api/v1/users', () => problem(401, 'unauthorized'));

    const nav = screen.getByRole('navigation', {name: 'Main'});
    await user.click(within(nav).getByRole('link', {name: 'People'}));

    expect(await screen.findByRole('heading', {level: 1, name: 'Sign in'})).toBeDefined();
    expect(router.state.location.search).toEqual({redirect: '/people'});
  });

  it("speaks British English whatever the browser's language", async () => {
    const browserLanguage = vi.spyOn(navigator, 'language', 'get').mockReturnValue('it-IT');
    try {
      const {user} = renderApp('/');
      await screen.findByRole('main');
      // React Aria re-reads the browser's language when this fires.
      act(() => {
        window.dispatchEvent(new Event('languagechange'));
      });

      const languages = Array.from(document.querySelectorAll('[lang]'), element =>
        element.getAttribute('lang')
      );
      expect(languages.length).toBeGreaterThan(0);
      expect(new Set(languages)).toEqual(new Set(['en-GB']));

      // S2's built-in labels follow the same language.
      await user.type(screen.getByRole('searchbox', {name: 'Search Beacon'}), 'handbook');
      expect(screen.getByRole('button', {name: 'Clear search'})).toBeDefined();
    } finally {
      browserLanguage.mockRestore();
      act(() => {
        window.dispatchEvent(new Event('languagechange'));
      });
    }
  });

  it('navigates between sections inside the app, without a page load', async () => {
    const {user, router} = renderApp('/');

    await user.click(await screen.findByRole('link', {name: 'Groups'}));

    await waitFor(() => expect(router.state.location.pathname).toBe('/groups'));
    expect(await screen.findByRole('heading', {name: 'Groups are on their way'})).toBeDefined();
  });
});

// Below 768px the navigation opens from a header button instead of the side column. jsdom applies
// no media queries, so the button is always present here.
describe('navigation overlay', () => {
  const overlay = () => screen.queryByRole('dialog', {name: 'Navigation'});

  it('opens from the header with every section, and Escape closes it and returns focus', async () => {
    const {user} = renderApp('/');
    const button = await screen.findByRole('button', {name: 'Open navigation'});

    await user.click(button);

    const dialog = await screen.findByRole('dialog', {name: 'Navigation'});
    for (const name of SECTIONS) {
      expect(within(dialog).getByRole('link', {name})).toBeDefined();
    }

    await user.keyboard('{Escape}');

    await waitFor(() => expect(overlay()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it('closes when a section is chosen, including the one already open', async () => {
    const {user, router} = renderApp('/');
    const button = await screen.findByRole('button', {name: 'Open navigation'});

    await user.click(button);
    const onHome = await screen.findByRole('dialog', {name: 'Navigation'});
    await user.click(within(onHome).getByRole('link', {name: 'Home'}));
    await waitFor(() => expect(overlay()).toBeNull());

    await user.click(button);
    const toGroups = await screen.findByRole('dialog', {name: 'Navigation'});
    await user.click(within(toGroups).getByRole('link', {name: 'Groups'}));
    await waitFor(() => expect(router.state.location.pathname).toBe('/groups'));
    await waitFor(() => expect(overlay()).toBeNull());
  });

  it('stays closed after going back to the page it was opened on', async () => {
    const {user, router} = renderApp('/');
    await user.click(await screen.findByRole('button', {name: 'Open navigation'}));
    const dialog = await screen.findByRole('dialog', {name: 'Navigation'});
    await user.click(within(dialog).getByRole('link', {name: 'Groups'}));
    await screen.findByRole('heading', {name: 'Groups are on their way'});
    expect(overlay()).toBeNull();

    await act(async () => router.history.back());

    await screen.findByRole('heading', {name: 'Your feed is on its way'});
    expect(overlay()).toBeNull();
  });
});
