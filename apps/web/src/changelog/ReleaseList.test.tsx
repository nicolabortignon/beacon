import type {Release} from '@beacon/core';
import {screen, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {renderComponent} from '../test/renderComponent';
import {ReleaseList} from './ReleaseList';

const releases: Release[] = [
  {
    version: '0.2.0',
    date: '2027-02-01',
    summary: 'Reactions and `polls`.',
    sections: [
      {
        title: 'Added',
        items: [
          'Reactions: six of them.',
          'Polls, with [a guide](https://example.com/polls), <b>no markup</b> and #hashtags.'
        ]
      },
      {title: 'Fixed', items: ['A crash when the feed was empty.']}
    ]
  },
  {
    version: '0.1.0',
    date: '2027-01-15',
    summary: null,
    sections: [{title: 'Added', items: ['Groups: open and closed.', 'Feeds. For everyone.']}]
  },
  {version: '0.0.1', date: '2026-12-31', summary: null, sections: []}
];

function release(version: string) {
  return screen.getByRole('article', {name: new RegExp(`^Beacon ${version.replaceAll('.', '\\.')}\\b`)});
}

describe('ReleaseList', () => {
  it('shows each release in the order given, with its version, release date and highlights', () => {
    renderComponent(<ReleaseList releases={releases} currentVersion="0.1.0" />);

    expect(screen.getAllByRole('heading', {level: 2}).map(heading => heading.textContent)).toEqual([
      'Beacon 0.2.0',
      'Beacon 0.1.0 Your version',
      'Beacon 0.0.1'
    ]);
    const date = within(release('0.2.0')).getByText('1 February 2027');
    expect(date.tagName).toBe('TIME');
    expect(date.getAttribute('datetime')).toBe('2027-02-01');
    expect(within(release('0.0.1')).getByText('31 December 2026').tagName).toBe('TIME');

    // The summary when there is one; otherwise the first words of each thing added.
    const summary = within(release('0.2.0')).getByRole('listitem');
    expect(summary.textContent).toBe('Reactions and polls.');
    expect(within(summary).getByText('polls').tagName).toBe('CODE');
    expect(within(release('0.1.0')).getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'Groups',
      'Feeds'
    ]);
  });

  it('marks the running version, and no other', () => {
    const {unmount} = renderComponent(<ReleaseList releases={releases} currentVersion="0.1.0" />);

    expect(screen.getAllByText('Your version')).toHaveLength(1);
    expect(screen.getByRole('heading', {level: 2, name: 'Beacon 0.1.0 Your version'})).toBeDefined();
    unmount();

    renderComponent(<ReleaseList releases={releases} currentVersion="0.3.0" />);
    expect(screen.queryByText('Your version')).toBeNull();
  });

  it("shows the running build's short commit next to the badge", () => {
    renderComponent(
      <ReleaseList releases={releases} currentVersion="0.1.0" currentCommit="0123456789abcdef" />
    );

    expect(screen.getAllByRole('heading', {level: 2}).map(heading => heading.textContent)).toEqual([
      'Beacon 0.2.0',
      'Beacon 0.1.0 Your version build 0123456',
      'Beacon 0.0.1'
    ]);
  });

  it("keeps all of a release's changes in a disclosure that opens from the keyboard", async () => {
    const {user} = renderComponent(<ReleaseList releases={releases} currentVersion="0.1.0" />);
    const newest = release('0.2.0');
    const toggle = within(newest).getByRole('button', {name: 'All changes in 0.2.0'});
    expect(toggle.closest('h3')).not.toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(within(newest).queryByRole('heading', {level: 4})).toBeNull();

    await user.tab();
    expect(document.activeElement).toBe(toggle);
    await user.keyboard('{Enter}');

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(within(newest).getAllByRole('heading', {level: 4}).map(heading => heading.textContent)).toEqual([
      'Added',
      'Fixed'
    ]);
    const added = within(newest).getByRole('heading', {level: 4, name: 'Added'}).nextElementSibling as HTMLElement;
    expect(within(added).getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'Reactions: six of them.',
      'Polls, with a guide (opens in a new tab), <b>no markup</b> and #hashtags.'
    ]);

    await user.keyboard(' ');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('shows entries as Beacon Markdown: links open safely, markup shows as text, hashtags stay words', async () => {
    const {user, container} = renderComponent(<ReleaseList releases={releases} currentVersion="0.1.0" />);
    await user.click(screen.getByRole('button', {name: 'All changes in 0.2.0'}));

    const link = screen.getByRole('link', {name: 'a guide (opens in a new tab)'});
    expect(link.getAttribute('href')).toBe('https://example.com/polls');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.getByText(/<b>no markup<\/b> and #hashtags\./)).toBeDefined();
    expect(container.querySelector('b')).toBeNull();
    // The guide is the only link: #hashtags doesn't lead to a hashtag's feed.
    expect(screen.getAllByRole('link')).toHaveLength(1);
  });

  it('leaves out the highlights and the disclosure when a release has nothing for them', () => {
    renderComponent(<ReleaseList releases={releases} currentVersion="0.1.0" />);

    expect(within(release('0.0.1')).queryByRole('list')).toBeNull();
    expect(within(release('0.0.1')).queryByRole('button')).toBeNull();
  });
});
