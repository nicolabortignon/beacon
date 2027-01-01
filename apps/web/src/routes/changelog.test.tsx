import {highlights, parseChangelog} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import changelog from '../../../../CHANGELOG.md?raw';
import {appVersion} from '../changelog/version';
import {renderApp} from '../test/renderApp';

describe("What's new page", () => {
  it('opens inside the app frame with the running version first, marked as yours', async () => {
    renderApp('/changelog');

    expect(await screen.findByRole('heading', {level: 1, name: "What's new"})).toBeDefined();
    await waitFor(() => expect(document.title).toBe("What's new · Beacon"));
    expect(screen.getByRole('navigation', {name: 'Main'})).toBeDefined();
    // The changelog and the version come from the same build, so the running version is the
    // newest release: the first one, right under the page's heading.
    const [newest] = screen.getAllByRole('heading', {level: 2});
    expect(newest?.textContent).toBe(`Beacon ${appVersion} Your version`);
  });

  it('lists every release in CHANGELOG.md, with its date and highlights', async () => {
    renderApp('/changelog');
    await screen.findByRole('heading', {level: 1, name: "What's new"});
    const releases = parseChangelog(changelog);

    // One per version heading in the file, counted apart from the parser.
    expect(screen.getAllByRole('heading', {level: 2})).toHaveLength(
      (changelog.match(/^## (?!\[Unreleased\])/gm) ?? []).length
    );
    expect(
      screen.getAllByRole('heading', {level: 2}).map(heading => heading.textContent)
    ).toEqual(
      releases.map(({version}) => `Beacon ${version}${version === appVersion ? ' Your version' : ''}`)
    );
    const first = screen.getByRole('article', {name: 'Beacon 0.0.1'});
    expect(within(first).getByText('31 December 2026').tagName).toBe('TIME');
    expect(within(first).getByRole('listitem').textContent).toBe(highlights(releases.at(-1)!)[0]);
    expect(within(first).getByRole('button', {name: 'All changes in 0.0.1'})).toBeDefined();
  });
});
