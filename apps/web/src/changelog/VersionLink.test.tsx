import {screen, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {renderComponent} from '../test/renderComponent';
import {appVersion} from './version';
import {VersionLink} from './VersionLink';

describe('VersionLink', () => {
  it("shows the running version and leads to What's new, which screen readers hear", async () => {
    const {user} = renderComponent(<VersionLink />);

    const link = screen.getByRole('link', {name: `Beacon ${appVersion}, what's new`});
    expect(link.textContent).toBe(`Beacon ${appVersion}`);
    expect(link.getAttribute('href')).toBe('/changelog');
    await user.tab();
    expect(document.activeElement).toBe(link);
  });

  it("adds the build's short commit to the same link, and to what screen readers hear", () => {
    renderComponent(<VersionLink commit="0123456789abcdef0123456789abcdef01234567" />);

    const link = screen.getByRole('link', {name: `Beacon ${appVersion}, build 0123456, what's new`});
    expect(link.textContent).toBe(`Beacon ${appVersion} · 0123456`);
    expect(link.getAttribute('href')).toBe('/changelog');
    // The commit is set apart (Geist Mono at the metadata size), inside the one link.
    expect(within(link).getByText('0123456').tagName).toBe('SPAN');
    expect(screen.getAllByRole('link')).toHaveLength(1);
  });

  it("shows the version it's given instead, such as the server's", () => {
    renderComponent(<VersionLink version="9.8.7" commit="abcdef0" />);

    const link = screen.getByRole('link', {name: "Beacon 9.8.7, build abcdef0, what's new"});
    expect(link.textContent).toBe('Beacon 9.8.7 · abcdef0');
  });

  it('shows the version alone when the commit is empty', () => {
    renderComponent(<VersionLink commit="" />);

    expect(screen.getByRole('link', {name: `Beacon ${appVersion}, what's new`}).textContent).toBe(
      `Beacon ${appVersion}`
    );
  });
});
