// The style macro's functions, called as plain functions, name the classes a macro call would make.
import {css, style} from '@react-spectrum/s2/style';
import {screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {renderComponent} from '../test/renderComponent';
import {hitArea} from '../ui/hitArea';
import {metaFont} from '../ui/meta';
import {appVersion} from './version';
import {VersionLink} from './VersionLink';

// The classes a style sets, without the marker each style() call adds for itself.
function classesOf(styles: string): string[] {
  return styles.split(' ').filter(name => name !== '' && !name.startsWith('-macro-static-'));
}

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
    expect(screen.getAllByRole('link')).toHaveLength(1);
  });

  it('is set in the metadata type throughout, and can be pressed over at least 24px square', () => {
    renderComponent(<VersionLink commit="0123456" />);

    const classes = screen.getByRole('link').className.split(' ');
    // Geist Mono at 12px on a 16px line, not S2's bold 14px link text.
    const meta = classesOf(style({...metaFont()}));
    expect(meta).toHaveLength(3);
    expect(classes).toEqual(expect.arrayContaining(meta));
    // 44px square on touch screens (ui/hitArea.test.ts).
    expect(classes).toContain(css(hitArea(24, 44)));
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
