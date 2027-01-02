import {highlights, parseChangelog} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import changelog from '../../../../CHANGELOG.md?raw';
import {appVersion} from '../changelog/version';
import {health} from '../test/fixtures';
import {renderApp} from '../test/renderApp';

describe("What's new page", () => {
  it('opens inside the app frame with the running version first, marked as yours with its build', async () => {
    renderApp('/changelog');

    expect(await screen.findByRole('heading', {level: 1, name: "What's new"})).toBeDefined();
    await waitFor(() => expect(document.title).toBe("What's new · Northwind"));
    expect(screen.getByRole('navigation', {name: 'Main'})).toBeDefined();
    // The changelog and the version come from the same build, so the running version is the
    // newest release: the first one, right under the page's heading. Its commit comes from
    // /api/health, which the mock server answers with "dev".
    const [newest] = screen.getAllByRole('heading', {level: 2});
    await within(newest!).findByText(`build ${health.commit}`);
    expect(newest?.textContent).toBe(`Beacon ${appVersion} Your version build ${health.commit}`);
  });

  it('keeps release notes to a reading column', async () => {
    renderApp('/changelog');

    await screen.findByRole('heading', {level: 1, name: "What's new"});
    expect(
      document.querySelector<HTMLElement>('[data-page-width]')?.dataset.pageWidth
    ).toBe('reading');
  });

  it('lists every release in CHANGELOG.md, with its date and highlights', async () => {
    renderApp('/changelog');
    await screen.findByRole('heading', {level: 1, name: "What's new"});
    const releases = parseChangelog(changelog);
    await screen.findByText(`build ${health.commit}`);

    // One per version heading in the file, counted apart from the parser.
    expect(screen.getAllByRole('heading', {level: 2})).toHaveLength(
      (changelog.match(/^## (?!\[Unreleased\])/gm) ?? []).length
    );
    expect(
      screen.getAllByRole('heading', {level: 2}).map(heading => heading.textContent)
    ).toEqual(
      releases.map(
        ({version}) =>
          `Beacon ${version}${version === appVersion ? ` Your version build ${health.commit}` : ''}`
      )
    );
    const first = screen.getByRole('article', {name: 'Beacon 0.0.1'});
    expect(within(first).getByText('31 December 2026').tagName).toBe('TIME');
    expect(within(first).getByRole('listitem').textContent).toBe(highlights(releases.at(-1)!)[0]);
    expect(within(first).getByRole('button', {name: 'All changes in 0.0.1'})).toBeDefined();
  });

  it("is reached from the version in the app frame's footer", async () => {
    const {user} = renderApp('/');
    await screen.findByRole('heading', {level: 1, name: 'Home'});

    // The footer appears once the server says which version it runs.
    const footer = await screen.findByRole('contentinfo');
    await user.click(
      await within(footer).findByRole('link', {
        name: `Beacon ${health.version}, build ${health.commit}, what's new`
      })
    );

    const heading = await screen.findByRole('heading', {level: 1, name: "What's new"});
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('leaves the version as text on the sign-in screen, where nobody is signed in', async () => {
    renderApp('/sign-in', {user: null});
    await screen.findByRole('heading', {level: 1, name: 'Sign in'});

    // The footer appears once the server says which version it runs.
    const footer = await screen.findByRole('contentinfo');
    expect(await within(footer).findByText(`Beacon ${health.version} · ${health.commit}`)).toBeDefined();
    expect(within(footer).queryByRole('link')).toBeNull();
  });
});
