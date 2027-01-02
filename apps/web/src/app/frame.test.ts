import {style} from '@react-spectrum/s2/style';
import {describe, expect, it} from 'vitest';
import globalCss from '../styles/global.css?raw';
import {SIDE_COLUMN, WIDE_FRAME} from './frame';

/** The CSS the style macro writes for `styles`, run here as a plain function. */
function cssOf(styles: object): string {
  const css: string[] = [];
  // The macro hands its CSS to `this.addAsset`.
  const macro = {addAsset: (asset: {content: string}) => css.push(asset.content)};
  Reflect.apply(style, macro, [styles]);
  return css.join('\n');
}

// The frame switches in three places that must agree: the shell's style-macro conditions (`lg`),
// the JS media query (which side navigation, header items and toasts to render), and the tab bar's
// scroll padding in global.css.
describe('the wide frame', () => {
  it('starts at S2’s lg breakpoint, 1024px, as the shell’s styles do', () => {
    expect(cssOf({width: {default: 0, lg: 1}})).toContain(`@media ${WIDE_FRAME}`);
    expect(WIDE_FRAME).toBe('(min-width: 64rem)');
  });

  it('is where the tab bar’s scroll padding stops', () => {
    expect(globalCss).toContain(`@media not all and ${WIDE_FRAME}`);
    expect(globalCss).not.toContain('48rem');
  });
});

// A page's side column (PageColumns), the chat split and `fillsWindow: 'wide'` switch at S2's `xl`:
// style-macro conditions written `xl`, and this query for what gets rendered.
describe('the side column', () => {
  it('starts at S2’s xl breakpoint, 1280px, as PageColumns’ styles do', () => {
    expect(cssOf({width: {default: 0, xl: 1}})).toContain(`@media ${SIDE_COLUMN}`);
    expect(SIDE_COLUMN).toBe('(min-width: 80rem)');
  });
});
