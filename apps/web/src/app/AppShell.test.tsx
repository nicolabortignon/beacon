import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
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

  it('has a search field labelled "Search Beacon"', async () => {
    renderApp('/');

    expect(await screen.findByRole('searchbox', {name: 'Search Beacon'})).toBeDefined();
  });

  it('renders the current page inside the main landmark', async () => {
    renderApp('/');

    const main = await screen.findByRole('main');
    expect(within(main).getByRole('heading', {name: 'Your feed is on its way'})).toBeDefined();
  });

  it('starts the tab order with a link that skips to the main content', async () => {
    const {user} = renderApp('/');
    const main = await screen.findByRole('main');

    await user.tab();

    const skipLink = screen.getByRole('link', {name: 'Skip to content'});
    expect(document.activeElement).toBe(skipLink);
    expect(skipLink.getAttribute('href')).toBe(`#${main.id}`);
  });

  it('shows the running server version in the page footer, outside the main content', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_request: Request) =>
        Response.json({
          status: 'ok',
          name: 'Beacon',
          version: '0.0.1',
          commit: 'dev',
          startedAt: '2026-12-30T12:00:00Z'
        })
      )
    );
    renderApp('/');

    const footer = await screen.findByRole('contentinfo');
    expect(footer.textContent).toBe('Beacon 0.0.1 · dev');
  });

  it('opens the account menu from the avatar button', async () => {
    const {user} = renderApp('/');

    await user.click(await screen.findByRole('button', {name: 'Account'}));

    expect(await screen.findByRole('menuitem', {name: 'Sign out'})).toBeDefined();
  });

  it('navigates between sections inside the app, without a page load', async () => {
    const {user, router} = renderApp('/');

    await user.click(await screen.findByRole('link', {name: 'Groups'}));

    await waitFor(() => expect(router.state.location.pathname).toBe('/groups'));
    expect(await screen.findByRole('heading', {name: 'Groups are on their way'})).toBeDefined();
  });
});
