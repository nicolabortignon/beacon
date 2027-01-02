import { colors, controlSize, radioSelectionIndicator } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import { contrastRatio } from './contrast';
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

  it('turns the ring negative in an invalid group, checked or not, as S2 does', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      expect(radioAppearance(c, size, { checked: false, disabled: false, invalid: true })).toEqual({ borderColor: c.negativeBorder, borderWidth: 2 });
      expect(radioAppearance(c, size, { checked: true, disabled: false, invalid: true }).borderColor).toBe(c.negativeBorder);
      expect(contrastRatio(c.negativeBorder, c.backgroundBase), scheme).toBeGreaterThanOrEqual(3);
    }
  });

  it('keeps a disabled radio in the disabled colour even when its group is invalid', () => {
    const c = colors.light;
    expect(radioAppearance(c, size, { checked: false, disabled: true, invalid: true }).borderColor).toBe(c.disabledContent);
  });
});

describe('switchColors', () => {
  it('turns the track neutral when on, never the accent, the neutral visual grey when off, with a white thumb', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      expect(switchColors(c, { disabled: false })).toEqual({ trackOn: c.neutralContent, trackOff: c.neutralVisual, thumb: c.staticWhite });
    }
  });

  it('keeps the off track at least 3:1 against the page, raised layers and trays, in both schemes (WCAG 1.4.11)', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      const { trackOff } = switchColors(c, { disabled: false });
      for (const [name, background] of Object.entries({ base: c.backgroundBase, layer1: c.backgroundLayer1, elevated: c.backgroundElevated })) {
        expect(contrastRatio(trackOff, background), `${scheme} off track on ${name}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('keeps the on track at least 3:1 against the page too, and tells on from off by more than the thumb', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      const { trackOn, trackOff } = switchColors(c, { disabled: false });
      for (const background of [c.backgroundBase, c.backgroundLayer1, c.backgroundElevated]) {
        expect(contrastRatio(trackOn, background), `${scheme} on track`).toBeGreaterThanOrEqual(3);
      }
      expect(trackOn).not.toBe(trackOff);
      expect(contrastRatio(trackOn, trackOff), scheme).toBeGreaterThanOrEqual(2);
    }
  });

  it('uses the disabled colours when disabled', () => {
    const c = colors.light;
    expect(switchColors(c, { disabled: true })).toEqual({ trackOn: c.disabledContent, trackOff: c.disabledBackground, thumb: c.staticWhite });
  });
});
