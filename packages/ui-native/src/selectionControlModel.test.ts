import { colors, controlSize, radioSelectionIndicator } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import { contrastRatio } from './contrast';
import {
  SWITCH_GEOMETRY,
  checkboxColors,
  choiceAccessibility,
  radioAppearance,
  s2SwitchColors,
  switchColors,
  switchGeometry,
  switchHandleTransform,
} from './selectionControlModel';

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

describe('choiceAccessibility', () => {
  it('makes a switch row one element: the switch role, the label as its name and the description as its hint', () => {
    expect(choiceAccessibility('switch', { label: 'Allow multiple answers', description: 'People can pick more than one.', checked: true, disabled: false })).toEqual({
      accessibilityRole: 'switch',
      accessibilityLabel: 'Allow multiple answers',
      accessibilityHint: 'People can pick more than one.',
      accessibilityState: { checked: true, disabled: false },
    });
  });

  it('leaves the hint out without a description, and says when the row is off and disabled', () => {
    expect(choiceAccessibility('switch', { label: 'Email me about mentions', checked: false, disabled: true })).toEqual({
      accessibilityRole: 'switch',
      accessibilityLabel: 'Email me about mentions',
      accessibilityHint: undefined,
      accessibilityState: { checked: false, disabled: true },
    });
    expect(choiceAccessibility('checkbox', { label: 'Pinned', description: '  ', checked: false, disabled: false }).accessibilityHint).toBeUndefined();
  });

  it('reads the description, then any extra hint', () => {
    const a11y = choiceAccessibility('radio', { label: 'Everyone', description: 'Anyone in the organisation', accessibilityHint: 'The current choice', checked: true, disabled: false });
    expect(a11y.accessibilityRole).toBe('radio');
    expect(a11y.accessibilityHint).toBe('Anyone in the organisation, The current choice');
  });
});

describe('s2SwitchColors', () => {
  it('draws S2’s off switch: a gray-25 track inside a gray-800 border, with a neutral handle', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      expect(s2SwitchColors(c, { selected: false, disabled: false })).toEqual({ track: c.gray[25], trackBorder: c.gray[800], handle: c.neutralBackground });
    }
  });

  it('fills the track with the neutral colour when on, never the accent, with a gray-25 handle', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      const on = s2SwitchColors(c, { selected: true, disabled: false });
      expect(on).toEqual({ track: c.neutralBackground, trackBorder: c.neutralBackground, handle: c.gray[25] });
      expect(Object.values(on)).not.toContain(c.accentBackground);
    }
  });

  it('keeps the off outline and the on fill at least 3:1 against the page, raised layers and trays, and the handle 3:1 against its track (WCAG 1.4.11)', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      const off = s2SwitchColors(c, { selected: false, disabled: false });
      const on = s2SwitchColors(c, { selected: true, disabled: false });
      for (const [name, background] of Object.entries({ base: c.backgroundBase, layer1: c.backgroundLayer1, elevated: c.backgroundElevated })) {
        expect(contrastRatio(off.trackBorder, background), `${scheme} off outline on ${name}`).toBeGreaterThanOrEqual(3);
        expect(contrastRatio(on.track, background), `${scheme} on track on ${name}`).toBeGreaterThanOrEqual(3);
      }
      expect(contrastRatio(off.handle, off.track), `${scheme} off handle`).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(on.handle, on.track), `${scheme} on handle`).toBeGreaterThanOrEqual(3);
    }
  });

  it('uses gray-400 for the neutral colour and the outline when disabled, as S2 does', () => {
    const c = colors.light;
    expect(s2SwitchColors(c, { selected: false, disabled: true })).toEqual({ track: c.gray[25], trackBorder: c.gray[400], handle: c.gray[400] });
    expect(s2SwitchColors(c, { selected: true, disabled: true })).toEqual({ track: c.gray[400], trackBorder: c.gray[400], handle: c.gray[25] });
  });
});

describe('switch geometry', () => {
  it('is S2’s medium switch at the touch scale: a 34 × 20 track with a 2px border and a 16px handle box', () => {
    expect(SWITCH_GEOMETRY).toMatchObject({ trackWidth: 34, trackHeight: 20, borderWidth: 2, handleSize: 16 });
  });

  it('draws the handle 8px smaller than the track when off and 6px smaller when on', () => {
    const g = SWITCH_GEOMETRY;
    expect(g.handleSize * switchHandleTransform(g, 0, false).scale).toBeCloseTo(g.trackHeight - 8);
    expect(g.handleSize * switchHandleTransform(g, 1, false).scale).toBeCloseTo(g.trackHeight - 6);
  });

  it('moves the handle to the end of the track when on, inside the border', () => {
    const g = SWITCH_GEOMETRY;
    expect(switchHandleTransform(g, 0, false).translateX).toBe(0);
    const on = switchHandleTransform(g, 1, false).translateX;
    expect(g.borderWidth + on + g.handleSize).toBe(g.trackWidth - g.borderWidth);
    expect(switchHandleTransform(g, 0.5, false).translateX).toBe(on / 2);
  });

  it('moves it the other way in a right-to-left layout, where the track starts at the right', () => {
    const g = SWITCH_GEOMETRY;
    expect(switchHandleTransform(g, 0, true)).toEqual(switchHandleTransform(g, 0, false));
    expect(switchHandleTransform(g, 1, true).translateX).toBe(-switchHandleTransform(g, 1, false).translateX);
    expect(switchHandleTransform(g, 1, true).scale).toBe(switchHandleTransform(g, 1, false).scale);
  });

  it('follows the track size it is given', () => {
    expect(switchGeometry(26, 16, 2)).toEqual({ trackWidth: 26, trackHeight: 16, borderWidth: 2, handleSize: 12, offScale: 8 / 12, onScale: 10 / 12, travel: 10 });
  });
});
