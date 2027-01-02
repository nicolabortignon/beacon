import {style} from '@react-spectrum/s2/style';
import {describe, expect, it} from 'vitest';
import globalCss from '../styles/global.css?raw';
import {WIDE_FRAME} from './frame';

// The frame switches in three places that must agree: the shell's style-macro conditions (`lg`),
// the JS media query (which side navigation, header items and toasts to render), and the tab bar's
// scroll padding in global.css.
describe('the wide frame', () => {
  it('starts at S2’s lg breakpoint, 1024px, as the shell’s styles do', () => {
    const css: string[] = [];
    // The style macro, run here as a plain function: it hands its CSS to `this.addAsset`.
    const macro = {addAsset: (asset: {content: string}) => css.push(asset.content)};
    Reflect.apply(style, macro, [{width: {default: 0, lg: 1}}]);

    expect(css.join('\n')).toContain(`@media ${WIDE_FRAME}`);
    expect(WIDE_FRAME).toBe('(min-width: 64rem)');
  });

  it('is where the tab bar’s scroll padding stops', () => {
    expect(globalCss).toContain(`@media not all and ${WIDE_FRAME}`);
    expect(globalCss).not.toContain('48rem');
  });
});
