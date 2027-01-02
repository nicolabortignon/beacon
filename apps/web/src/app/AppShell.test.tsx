import {orgLogo} from '@beacon/core';
import {initialsHueFor} from '@beacon/tokens';
// The style macro's `css()` and `style()`, called as plain functions, name the classes a macro
// call would make.
import {css, style} from '@react-spectrum/s2/style';
import {QueryClientProvider} from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider
} from '@tanstack/react-router';
import {act, render, screen, waitFor, within} from '@testing-library/react';
import type {ComponentProps, ReactNode} from 'react';
import {describe, expect, it, vi} from 'vitest';
import {personHref} from '../lib/links';
import {createQueryClient} from '../lib/queryClient';
import {admin, member, owner} from '../test/fixtures';
import {json, type MockRoutes, mockApi, personPhoto, problem, withPhoto} from '../test/mockApi';
import {moderationCase, moderationQueue} from '../test/moderationQueueFixtures';
import {renderApp} from '../test/renderApp';
import {setScreenWidth} from '../test/screenWidth';
import {hitArea} from '../ui/hitArea';
import {UnreadCountsProvider} from '../ui/unread';
import {AppRoot, AppShell} from './AppShell';
import {PageHeading} from './PageHeading';

const SECTIONS = ['Home', 'Groups', 'Chat', 'People', 'Admin'];

/** Whether `element` has every class `styles` sets (less the marker each style() call adds). */
function hasStyle(element: Element | null, styles: string): boolean {
  const own = new Set(element?.getAttribute('class')?.split(' '));
  return styles
    .split(' ')
    .filter(name => name !== '' && !name.startsWith('-macro-static-'))
    .every(name => own.has(name));
}

describe('AppShell', () => {
  it('lists every section in the main navigation', async () => {
    renderApp('/');

    const nav = await screen.findByRole('navigation', {name: 'Main'});
    for (const name of SECTIONS) {
      expect(within(nav).getByRole('link', {name})).toBeDefined();
    }
  });

  it('marks Admin as the current section on the admin pages', async () => {
    renderApp('/admin/people');

    const nav = await screen.findByRole('navigation', {name: 'Main'});
    expect(within(nav).getByRole('link', {name: 'Admin'}).getAttribute('aria-current')).toBe(
      'page'
    );
  });

  it('marks only the current section as the current page', async () => {
    renderApp('/chat');

    const nav = await screen.findByRole('navigation', {name: 'Main'});
    expect(within(nav).getByRole('link', {name: 'Chat'}).getAttribute('aria-current')).toBe('page');
    expect(within(nav).getByRole('link', {name: 'Home'}).getAttribute('aria-current')).toBeNull();
  });

  it("shows Beacon's wordmark without a logo, and the organisation's name in titles", async () => {
    renderApp('/');

    const header = await screen.findByRole('banner');
    expect(within(header).getByText('Beacon')).toBeDefined();
    expect(header.querySelector('img')).toBeNull();
    await waitFor(() => expect(document.title).toBe('Home · Northwind'));
  });

  it("shows the organisation's logo and name in the header once it has a logo", async () => {
    const logo = orgLogo('0190a5d2-0000-7000-8000-00000000a001');
    renderApp('/', {orgName: 'Northwind Trading Company of Leeds', orgLogo: logo});

    const header = await screen.findByRole('banner');
    // Cut short with an ellipsis when it's long, with the full name still there to read.
    const name = within(header).getByText('Northwind Trading Company of Leeds');
    expect(name.getAttribute('title')).toBe('Northwind Trading Company of Leeds');
    const mark = header.querySelector('img');
    expect(mark?.getAttribute('src')).toBe(logo.small);
    expect(mark?.getAttribute('alt')).toBe('');
    expect(within(header).queryByText('Beacon')).toBeNull();
    // Search and the account menu are still there.
    expect(within(header).getByRole('searchbox', {name: 'Search Beacon'})).toBeDefined();
    expect(within(header).getByRole('button', {name: 'Account'})).toBeDefined();
    expect(document.title).toBe('Home · Northwind Trading Company of Leeds');
  });

  it('keeps a long name and a logo inside a 320px window, the name cut short', async () => {
    setScreenWidth(320);
    const logo = orgLogo('0190a5d2-0000-7000-8000-00000000a001');
    // 55 characters, as in the QA that found it.
    const orgName = 'The Northwind Trading and Shipping Company of Leeds Ltd';
    renderApp('/', {orgName, orgLogo: logo});

    const header = await screen.findByRole('banner');
    // The shell's one column below 1024px is `1fr`, which is never narrower than the least width
    // of what's in it. The header's least width would count the brand at its full 208px beside the
    // search field: 36px past 320, so the page scrolled sideways and the tab bar's Me was cut off.
    // Allowed to shrink below that, the header is the window's width, and the name gives way.
    expect(hasStyle(header, style({minWidth: 0}))).toBe(true);
    const name = within(header).getByText(orgName);
    expect(
      hasStyle(name, style({overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis'}))
    ).toBe(true);
    // The full name is still in the text, for screen readers, and in a tooltip.
    expect(name.getAttribute('title')).toBe(orgName);
    // The logo keeps its 32px, beside the shortened name.
    const mark = header.querySelector('img');
    expect(mark?.getAttribute('width')).toBe('32');
    expect(hasStyle(mark, style({flexShrink: 0}))).toBe(true);
    // The tab bar is still there, Me and all.
    expect(screen.getByRole('link', {name: 'Me'})).toBeDefined();
  });

  it('has a search field labelled "Search Beacon" in a search landmark', async () => {
    renderApp('/');

    const searchbox = await screen.findByRole('searchbox', {name: 'Search Beacon'});
    // <search> is the search landmark; Testing Library's role table doesn't map it yet.
    expect(searchbox.closest('search')).not.toBeNull();
  });

  it('opens the search page for what is typed in the header, then clears the header', async () => {
    const {user, router, api} = renderApp('/', {
      routes: {
        'GET /api/v1/search': () =>
          json({
            items: [],
            nextCursor: null,
            topPeople: [],
            topGroups: [],
            morePeople: false,
            moreGroups: false,
            hashtags: []
          })
      }
    });
    const searchbox = await screen.findByRole<HTMLInputElement>('searchbox', {
      name: 'Search Beacon'
    });

    await user.type(searchbox, '  staff handbook {Enter}');

    expect(await screen.findByRole('heading', {level: 1, name: 'Search'})).toBeDefined();
    expect(router.state.location.pathname).toBe('/search');
    expect(router.state.location.search).toEqual({q: 'staff handbook'});
    // The page's own field holds the query now.
    expect(screen.getByRole<HTMLInputElement>('searchbox', {name: 'Search for'}).value).toBe(
      'staff handbook'
    );
    expect(searchbox.value).toBe('');
    await waitFor(() => expect(api.calls('GET /api/v1/search')).toHaveLength(1));
  });

  it('stays put when the header search is blank', async () => {
    const {user, router} = renderApp('/');
    const searchbox = await screen.findByRole('searchbox', {name: 'Search Beacon'});

    await user.type(searchbox, '   {Enter}');

    expect(router.state.location.pathname).toBe('/');
  });

  it('renders the current page inside the main landmark', async () => {
    renderApp('/');

    const main = await screen.findByRole('main');
    expect(within(main).getByRole('heading', {level: 1, name: 'Home'})).toBeDefined();
  });

  it("starts the tab order with a link that skips to the page's heading", async () => {
    const {user} = renderApp('/');
    const heading = await screen.findByRole('heading', {level: 1, name: 'Home'});

    await user.tab();

    const skipLink = screen.getByRole('link', {name: 'Skip to content'});
    expect(document.activeElement).toBe(skipLink);
    expect(skipLink.getAttribute('href')).toBe(`#${heading.id}`);
    expect(heading.getAttribute('tabindex')).toBe('-1');
  });

  it("moves focus to the new page's heading after navigating, but not on the first load", async () => {
    const {user} = renderApp('/');
    const home = await screen.findByRole('heading', {level: 1, name: 'Home'});
    expect(document.activeElement).not.toBe(home);

    const nav = screen.getByRole('navigation', {name: 'Main'});
    await user.click(within(nav).getByRole('link', {name: 'Groups'}));

    const groups = await screen.findByRole('heading', {level: 1, name: 'Groups'});
    await waitFor(() => expect(document.activeElement).toBe(groups));
  });

  it('shows the running server version in the page footer, outside the main content', async () => {
    renderApp('/');

    const footer = await screen.findByRole('contentinfo');
    expect(within(footer).getAllByRole('link')[0]?.textContent).toBe('Beacon 0.0.2 · dev');
    // The owner also has the Current deployment link beside it (Nunki).
    expect(within(footer).getByRole('link', {name: 'Current deployment'})).toBeDefined();
  });

  it('shows your initials on your own Spectrum colour as the account button', async () => {
    renderApp('/');

    const account = await screen.findByRole('button', {name: 'Account'});
    await waitFor(() => expect(account.textContent).toBe('ML'));
    expect(account.querySelector('[data-hue]')?.getAttribute('data-hue')).toBe(
      initialsHueFor(owner.id)
    );
  });

  it('shows your photo as the account button, once you have one', async () => {
    renderApp('/', {user: withPhoto(owner, 7)});

    const account = await screen.findByRole('button', {name: 'Account'});
    await waitFor(() =>
      expect(account.querySelector('img')?.getAttribute('src')).toBe(personPhoto(7).thumb)
    );
    // The button keeps its name; the photo is decorative.
    expect(account.querySelector('img')?.getAttribute('alt')).toBe('');
  });

  it('lets the account button be pressed over 44px square on touch screens', async () => {
    renderApp('/');

    const account = await screen.findByRole('button', {name: 'Account'});
    // The circle is 32px (40px on touch screens); ui/hitArea.test.ts.
    expect(account.className.split(' ')).toContain(css(hitArea(24, 44)));
  });

  it("opens the account menu with the person's name, then Profile, Saved, Settings and Sign out", async () => {
    const {user} = renderApp('/');

    await user.click(await screen.findByRole('button', {name: 'Account'}));

    const menu = await screen.findByRole('menu');
    expect(within(menu).getByText('Maya Lindqvist')).toBeDefined();
    expect(within(menu).getByText('maya@northwind.example')).toBeDefined();
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map(item => [item.textContent, item.getAttribute('href')])).toEqual([
      ['Profile', `/people/${owner.id}`],
      ['Saved', '/saved'],
      ['Settings', '/settings/profile'],
      ['Sign out', null]
    ]);
  });

  it('opens the Saved page from the account menu', async () => {
    const {user, router} = renderApp('/', {
      routes: {'GET /api/v1/me/saved-posts': () => json({items: [], nextCursor: null})}
    });

    await user.click(await screen.findByRole('button', {name: 'Account'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Saved'}));

    expect(await screen.findByRole('heading', {level: 1, name: 'Saved'})).toBeDefined();
    expect(router.state.location.pathname).toBe('/saved');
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
    await screen.findByRole('heading', {level: 1, name: 'Groups'});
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
    expect(await screen.findByRole('heading', {level: 1, name: 'Groups'})).toBeDefined();
  });
});

// Below 1024px (phones, and tablets held upright) the main navigation is a tab bar along the
// bottom, as in the mobile app: Home, Groups, Chat, Notifications and Me, with People, Settings and
// Admin opening from the Me page. jsdom's window is 1024px wide, so the tests above get the wide
// layout; these set a narrower width.
describe('tab bar (below 1024px)', () => {
  const TABS = ['Home', 'Groups', 'Chat', 'Notifications', 'Me'];
  const mainNav = () => screen.getByRole('navigation', {name: 'Main'});

  it('is the main navigation, with Home, Groups, Chat, Notifications and Me', async () => {
    setScreenWidth(375);
    renderApp('/');

    const nav = await screen.findByRole('navigation', {name: 'Main'});
    expect(within(nav).getAllByRole('link').map(link => link.textContent)).toEqual(TABS);
  });

  it('leaves only the wordmark and search in the header', async () => {
    setScreenWidth(375);
    renderApp('/');
    await screen.findByRole('navigation', {name: 'Main'});

    expect(screen.getByRole('searchbox', {name: 'Search Beacon'})).toBeDefined();
    expect(screen.queryByRole('button', {name: 'Open navigation'})).toBeNull();
    expect(screen.queryByRole('button', {name: 'Account'})).toBeNull();
  });

  it("marks the current section's tab as the current page", async () => {
    setScreenWidth(375);
    renderApp('/groups');
    await screen.findByRole('heading', {level: 1, name: 'Groups'});

    const tab = (name: string) => within(mainNav()).getByRole('link', {name});
    expect(tab('Groups').getAttribute('aria-current')).toBe('page');
    expect(tab('Home').getAttribute('aria-current')).toBeNull();
  });

  it.each(['/me', '/people', '/settings/profile', '/admin/people'])(
    'marks Me as the current page on %s, which opens from the Me page',
    async path => {
      setScreenWidth(375);
      renderApp(path);
      await screen.findByRole('heading', {level: 1});

      expect(within(mainNav()).getByRole('link', {name: 'Me'}).getAttribute('aria-current')).toBe(
        'page'
      );
    }
  );

  it('marks Me on your own profile, and no tab on anyone else\'s', async () => {
    setScreenWidth(375);
    const {unmount} = renderApp(personHref(owner.id));
    await screen.findByRole('navigation', {name: 'Main'});
    await waitFor(() =>
      expect(within(mainNav()).getByRole('link', {name: 'Me'}).getAttribute('aria-current')).toBe(
        'page'
      )
    );
    unmount();

    renderApp(personHref(member.id));
    await screen.findByRole('navigation', {name: 'Main'});
    // Signed in (the account's own profile would be marked by now), yet nothing is current.
    await screen.findByRole('link', {name: 'Me'});
    for (const link of within(mainNav()).getAllByRole('link')) {
      expect(link.getAttribute('aria-current')).toBeNull();
    }
  });

  it.each([
    ['Notifications', '/notifications', 'Notifications'],
    ['Me', '/me', 'Me']
  ])(
    "opens %s inside the app and moves focus to the page's heading",
    async (tab, path, heading) => {
      setScreenWidth(375);
      const {user, router} = renderApp('/');
      await screen.findByRole('heading', {level: 1, name: 'Home'});

      await user.click(within(mainNav()).getByRole('link', {name: tab}));

      await waitFor(() => expect(router.state.location.pathname).toBe(path));
      const pageHeading = await screen.findByRole('heading', {level: 1, name: heading});
      await waitFor(() => expect(document.activeElement).toBe(pageHeading));
    }
  );

  // A tablet held upright gets the whole width for the page, where a side navigation would leave
  // it about 500px.
  it('is the main navigation at 768px (a tablet held upright), as on phones', async () => {
    setScreenWidth(768);
    renderApp('/');

    const nav = await screen.findByRole('navigation', {name: 'Main'});
    expect(within(nav).getAllByRole('link').map(link => link.textContent)).toEqual(TABS);
    expect(screen.getAllByRole('navigation', {name: 'Main'})).toHaveLength(1);
    expect(within(screen.getByRole('banner')).queryByRole('link')).toBeNull();
    expect(screen.queryByRole('button', {name: 'Account'})).toBeNull();
  });

  it('gives way to the side navigation from 1024px, and comes back below it', async () => {
    const display = setScreenWidth(1023);
    renderApp('/');
    await screen.findByRole('navigation', {name: 'Main'});
    expect(within(mainNav()).getByRole('link', {name: 'Me'})).toBeDefined();

    display.resize(1024);
    expect(within(mainNav()).getByRole('link', {name: 'People'})).toBeDefined();
    expect(within(mainNav()).queryByRole('link', {name: 'Me'})).toBeNull();
    expect(screen.getByRole('button', {name: 'Account'})).toBeDefined();

    display.resize(1023);
    expect(within(mainNav()).getByRole('link', {name: 'Me'})).toBeDefined();
    expect(screen.queryByRole('button', {name: 'Account'})).toBeNull();
  });
});

describe('unread counts', () => {
  const unread = (chat: number, notifications: number) =>
    function Unread({children}: {children: ReactNode}) {
      return <UnreadCountsProvider value={{chat, notifications}}>{children}</UnreadCountsProvider>;
    };
  const mainNav = () => screen.getByRole('navigation', {name: 'Main'});

  it('has a Notifications link in the header from 1024px, beside the account menu', async () => {
    renderApp('/');

    const header = await screen.findByRole('banner');
    const link = within(header).getByRole('link', {name: 'Notifications'});
    expect(link.getAttribute('href')).toBe('/notifications');
    expect(within(header).getByRole('button', {name: 'Account'})).toBeDefined();
  });

  it('marks the header link as the current page on the notifications page', async () => {
    renderApp('/notifications');

    const header = await screen.findByRole('banner');
    const link = within(header).getByRole('link', {name: 'Notifications'});
    expect(link.getAttribute('aria-current')).toBe('page');
  });

  it('shows unread chats in the side navigation and notifications in the header', async () => {
    renderApp('/', {wrapper: unread(3, 12)});

    await screen.findByRole('navigation', {name: 'Main'});
    const chat = within(mainNav()).getByRole('link', {name: 'Chat, 3 unread'});
    expect(within(chat).getByText('3').closest('[aria-hidden="true"]')).not.toBeNull();
    const header = screen.getByRole('banner');
    expect(within(header).getByRole('link', {name: 'Notifications, 12 unread'})).toBeDefined();
  });

  it('shows them on the Chat and Notifications tabs below 1024px', async () => {
    setScreenWidth(375);
    renderApp('/', {wrapper: unread(3, 12)});

    await screen.findByRole('navigation', {name: 'Main'});
    expect(within(mainNav()).getByRole('link', {name: 'Chat, 3 unread'})).toBeDefined();
    expect(within(mainNav()).getByRole('link', {name: 'Notifications, 12 unread'})).toBeDefined();
    expect(within(screen.getByRole('banner')).queryByRole('link')).toBeNull();
  });

  it('shows no badges when nothing is unread', async () => {
    renderApp('/', {wrapper: unread(0, 0)});

    await screen.findByRole('navigation', {name: 'Main'});
    expect(within(mainNav()).getByRole('link', {name: 'Chat'}).textContent).toBe('Chat');
    const header = screen.getByRole('banner');
    expect(within(header).getByRole('link', {name: 'Notifications'}).textContent).toBe('');
  });
});

// People who moderate (the overview's scope isn't `none`) get Reports in the main navigation,
// with the open cases as its badge. Owners and admins find it under Admin instead, one of Admin's
// tabs, so Admin carries the count for them. On narrow screens it opens from the Me page.
describe('Reports', () => {
  const OVERVIEW = 'GET /api/v1/moderation/overview';
  const moderating = (openCases: number, scope = 'groups'): MockRoutes => ({
    [OVERVIEW]: () => json({scope, openCases})
  });
  const mainNav = () => screen.getByRole('navigation', {name: 'Main'});
  const hrefs = () =>
    within(mainNav())
      .getAllByRole('link')
      .map(link => link.getAttribute('href'));

  it('is in the main navigation for group moderators, with the open count', async () => {
    renderApp('/', {user: member, routes: moderating(3)});

    const reports = await within(await screen.findByRole('navigation', {name: 'Main'})).findByRole(
      'link',
      {name: 'Reports, 3 open'}
    );
    expect(reports.getAttribute('href')).toBe('/moderation');
    expect(within(reports).getByText('3').closest('[aria-hidden="true"]')).not.toBeNull();
    expect(hrefs()).toEqual(['/', '/groups', '/chat', '/people', '/moderation']);
  });

  it('is under Admin for owners, so Admin carries the open count', async () => {
    renderApp('/', {routes: moderating(3, 'organisation')});

    const adminLink = await within(await screen.findByRole('navigation', {name: 'Main'})).findByRole(
      'link',
      {name: 'Admin, 3 open reports'}
    );
    expect(adminLink.getAttribute('href')).toBe('/admin/people');
    expect(within(adminLink).getByText('3').closest('[aria-hidden="true"]')).not.toBeNull();
    expect(hrefs()).toEqual(['/', '/groups', '/chat', '/people', '/admin/people']);
  });

  it('is under Admin for admins too, counting one open report', async () => {
    renderApp('/', {user: admin, routes: moderating(1, 'organisation')});

    await within(await screen.findByRole('navigation', {name: 'Main'})).findByRole('link', {
      name: 'Admin, 1 open report'
    });
    expect(within(mainNav()).queryByRole('link', {name: /Reports/})).toBeNull();
  });

  it('is not there for people who moderate nothing, and nor is Admin', async () => {
    const {api} = renderApp('/', {user: member});

    await screen.findByRole('navigation', {name: 'Main'});
    await waitFor(() => expect(api.calls(OVERVIEW)).toHaveLength(1));
    expect(within(mainNav()).queryByRole('link', {name: /Reports/})).toBeNull();
    expect(within(mainNav()).queryByRole('link', {name: /Admin/})).toBeNull();
  });

  it('shows 99+ once the server stops counting, and no badge with nothing open', async () => {
    const {unmount} = renderApp('/', {user: member, routes: moderating(100)});
    const reports = await within(await screen.findByRole('navigation', {name: 'Main'})).findByRole(
      'link',
      {name: 'Reports, 99+ open'}
    );
    expect(within(reports).getByText('99+')).toBeDefined();
    unmount();

    const {unmount: unmountOwner} = renderApp('/', {routes: moderating(100, 'organisation')});
    const adminLink = await within(
      await screen.findByRole('navigation', {name: 'Main'})
    ).findByRole('link', {name: 'Admin, 99+ open reports'});
    expect(within(adminLink).getByText('99+')).toBeDefined();
    unmountOwner();

    renderApp('/', {user: member, routes: moderating(0)});
    const quiet = await within(await screen.findByRole('navigation', {name: 'Main'})).findByRole(
      'link',
      {name: 'Reports'}
    );
    expect(quiet.textContent).toBe('Reports');
  });

  it('is the current section on the queue and on a case, for group moderators', async () => {
    const c = moderationCase(1);
    renderApp(`/moderation/${c.id}`, {
      user: member,
      routes: moderationQueue({cases: [c], scope: 'groups'})
    });

    await screen.findByRole('heading', {level: 1, name: 'Report about a post'});
    const reports = await within(mainNav()).findByRole('link', {name: /^Reports/});
    expect(reports.getAttribute('aria-current')).toBe('page');
  });

  it('leaves Admin the current section on the queue and on a case, for owners', async () => {
    const c = moderationCase(1);
    const {unmount} = renderApp('/moderation', {routes: moderationQueue({cases: [c]})});

    await screen.findByRole('heading', {level: 1, name: 'Reports'});
    const adminLink = await within(mainNav()).findByRole('link', {name: /^Admin/});
    expect(adminLink.getAttribute('aria-current')).toBe('page');
    unmount();

    renderApp(`/moderation/${c.id}`, {routes: moderationQueue({cases: [c]})});
    await screen.findByRole('heading', {level: 1, name: 'Report about a post'});
    expect(
      within(mainNav()).getByRole('link', {name: /^Admin/}).getAttribute('aria-current')
    ).toBe('page');
  });

  it('marks Me on the queue below 1024px, as it opens from the Me page', async () => {
    setScreenWidth(375);
    renderApp('/moderation', {routes: moderationQueue({cases: []})});
    await screen.findByRole('heading', {level: 1, name: 'Reports'});

    expect(within(mainNav()).getByRole('link', {name: 'Me'}).getAttribute('aria-current')).toBe(
      'page'
    );
  });
});

// A page fills the window (rule 1's exception) when its route asks: always (`true`, a chat
// conversation), or only from SIDE_COLUMN, 1280px (`'wide'`, the chat split view's layout route).
// These render the frame around a test page that asks for each, apart from the chat routes.
describe('pages that fill the window', () => {
  function renderFrameAround(fillsWindow: boolean | 'wide') {
    mockApi();
    const queryClient = createQueryClient({maxRetries: 0});
    const rootRoute = createRootRoute({component: AppRoot});
    const shellRoute = createRoute({
      getParentRoute: () => rootRoute,
      id: 'shell',
      component: AppShell
    });
    const pageRoute = createRoute({
      getParentRoute: () => shellRoute,
      path: '/',
      staticData: {fillsWindow},
      component: () => <PageHeading>Chat</PageHeading>
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([shellRoute.addChildren([pageRoute])]),
      history: createMemoryHistory({initialEntries: ['/']}),
      Wrap: ({children}) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      )
    });
    // The app's router type is registered for RouterProvider; this one has its own small tree.
    const provided = router as unknown as ComponentProps<typeof RouterProvider>['router'];
    return render(<RouterProvider router={provided} />);
  }

  const fillsWindow = () => document.querySelector('[data-fills-window]') !== null;

  it("fills the window from 1280px with 'wide', and grows with its content below", async () => {
    const display = setScreenWidth(1024);
    renderFrameAround('wide');
    await screen.findByRole('heading', {level: 1, name: 'Chat'});
    expect(fillsWindow()).toBe(false);

    display.resize(1280);
    expect(fillsWindow()).toBe(true);

    display.resize(1279);
    expect(fillsWindow()).toBe(false);
  });

  it.each([375, 1024, 1280])('fills the window at %ipx with true', async width => {
    setScreenWidth(width);
    renderFrameAround(true);
    await screen.findByRole('heading', {level: 1, name: 'Chat'});

    expect(fillsWindow()).toBe(true);
  });

  it('grows with its content at every width otherwise', async () => {
    setScreenWidth(1920);
    renderFrameAround(false);
    await screen.findByRole('heading', {level: 1, name: 'Chat'});

    expect(fillsWindow()).toBe(false);
  });
});
