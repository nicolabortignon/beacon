// The style macro's functions, called as plain functions, name the classes a macro call would make.
import {css, style} from '@react-spectrum/s2/style';
import {screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {postHref} from '../lib/links';
import {renderComponent} from '../test/renderComponent';
import {hitArea} from '../ui/hitArea';
import {RelativeTime} from './RelativeTime';

const POST = '0190a5d3-0000-7000-c000-000000000001';

// The classes a style sets, without the marker each style() call adds for itself.
function classesOf(styles: string): string[] {
  return styles.split(' ').filter(name => name !== '' && !name.startsWith('-macro-static-'));
}

describe('RelativeTime', () => {
  it('links to the post with its time', () => {
    renderComponent(<RelativeTime iso="2026-12-30T10:00:00Z" href={postHref(POST)} />);

    const link = screen.getByRole('link');
    expect(link.getAttribute('href')).toBe(`/posts/${POST}`);
    expect(link.querySelector('time')?.getAttribute('dateTime')).toBe('2026-12-30T10:00:00Z');
  });

  it('can be pressed over at least 24px square, on touch screens too', () => {
    renderComponent(<RelativeTime iso="2026-12-30T10:00:00Z" href={postHref(POST)} />);

    const classes = screen.getByRole('link').className.split(' ');
    // 24px on touch screens as well: the author's name is 4px above it, and a taller area would
    // take their taps (ui/hitArea.test.ts).
    expect(classes).toContain(css(hitArea(24, 24)));
    // The box the area is centred on.
    expect(classes).toEqual(expect.arrayContaining(classesOf(style({position: 'relative'}))));
  });
});
