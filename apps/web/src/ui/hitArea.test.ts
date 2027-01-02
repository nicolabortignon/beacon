import {describe, expect, it} from 'vitest';
import {hitArea} from './hitArea';

const TOUCH = '@media not ((hover: hover) and (pointer: fine))';

// The CSS for pointers that hover precisely (a mouse, a trackpad) and for touch screens.
function split(css: string): {fine: string; touch: string} {
  const [fine = '', touch = ''] = css.split(TOUCH);
  return {fine, touch};
}

describe('hitArea', () => {
  it('draws the area with a pseudo-element, so nothing in the layout moves', () => {
    const {fine} = split(hitArea());

    expect(fine).toContain('&::before {');
    expect(fine).toContain('content: "";');
    expect(fine).toContain('position: absolute;');
  });

  it('is at least 24px square: each side shorter than that moves out by up to 12px', () => {
    const {fine} = split(hitArea());

    expect(fine).toContain('inset-block: min(0px, 50% - 12px);');
    expect(fine).toContain('inset-inline: min(0px, 50% - 12px);');
  });

  it('is at least 44px square on touch screens', () => {
    const {touch} = split(hitArea());

    expect(touch).toContain('inset-block: min(0px, 50% - 22px);');
    expect(touch).toContain('inset-inline: min(0px, 50% - 22px);');
  });

  it('takes other sizes', () => {
    const {fine, touch} = split(hitArea(32, 48));

    expect(fine).toContain('inset-block: min(0px, 50% - 16px);');
    expect(touch).toContain('inset-block: min(0px, 50% - 24px);');
  });
});
