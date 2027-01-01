import { colors, controlSize, radioSelectionIndicator } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import { checkboxColors, radioAppearance, switchColors } from './selectionControlModel';

const schemes = ['light', 'dark'] as const;
const size = controlSize.mobile.medium;

describe('checkboxColors', () => {
  it('outlines an unchecked box in the strong border colour', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      expect(checkboxColors(c, { checked: false, disabled: false })).toEqual({ border: c.borderStrong, fill: 'transparent', tick: 'transparent' });
    }
  });

  it('fills a checked box in the neutral colour, never the accent, with a tick in the background colour', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      const checked = checkboxColors(c, { checked: true, disabled: false });
      expect(checked).toEqual({ border: c.neutralContent, fill: c.neutralContent, tick: c.backgroundBase });
      expect(Object.values(checked)).not.toContain(c.accentBackground);
    }
  });

  it('draws a disabled box in the disabled colour, checked or not', () => {
    const c = colors.light;
    expect(checkboxColors(c, { checked: false, disabled: true })).toEqual({ border: c.disabledContent, fill: 'transparent', tick: 'transparent' });
    expect(checkboxColors(c, { checked: true, disabled: true })).toEqual({ border: c.disabledContent, fill: c.disabledContent, tick: c.backgroundBase });
  });
});

describe('radioAppearance', () => {
  it('draws an unchecked radio as a thin ring in the strong border colour', () => {
    const c = colors.light;
    expect(radioAppearance(c, size, { checked: false, disabled: false })).toEqual({ borderColor: c.borderStrong, borderWidth: 2 });
  });

  it('thickens a checked ring in the neutral colour until only the selection dot is left inside', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      const checked = radioAppearance(c, size, { checked: true, disabled: false });
      expect(checked.borderColor).toBe(c.neutralContent);
      expect(size - 2 * checked.borderWidth).toBe(radioSelectionIndicator);
    }
  });

  it('draws a disabled radio in the disabled colour', () => {
    const c = colors.dark;
    expect(radioAppearance(c, size, { checked: true, disabled: true }).borderColor).toBe(c.disabledContent);
  });
});

describe('switchColors', () => {
  it('turns the track neutral when on, never the accent, grey when off, with a white thumb', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      expect(switchColors(c, { disabled: false })).toEqual({ trackOn: c.neutralContent, trackOff: c.gray[300], thumb: c.staticWhite });
    }
  });

  it('uses the disabled colours when disabled', () => {
    const c = colors.light;
    expect(switchColors(c, { disabled: true })).toEqual({ trackOn: c.disabledContent, trackOff: c.disabledBackground, thumb: c.staticWhite });
  });
});
