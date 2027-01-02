import { colors } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import { toggleButtonAccessibility, toggleButtonColors, toggleButtonPadding } from './toggleButtonModel';

const schemes = ['light', 'dark'] as const;
const idle = { selected: false, pressed: false, disabled: false };

describe('toggleButtonColors', () => {
  it('fills a selected button in the neutral colour with light text, never the accent', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      const selected = toggleButtonColors(c, { ...idle, selected: true });
      expect(selected).toEqual({ background: c.neutralBackground, label: c.gray[25] });
      expect(Object.values(selected)).not.toContain(c.accentBackground);
    }
  });

  it('shows an unselected button on gray-100, or on nothing when quiet, with neutral text', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      expect(toggleButtonColors(c, idle)).toEqual({ background: c.gray[100], label: c.neutralContent });
      expect(toggleButtonColors(c, { ...idle, quiet: true })).toEqual({ background: 'transparent', label: c.neutralContent });
    }
  });

  it('moves a pressed button one step along its ramp', () => {
    const c = colors.light;
    expect(toggleButtonColors(c, { ...idle, pressed: true }).background).toBe(c.gray[200]);
    expect(toggleButtonColors(c, { ...idle, pressed: true, quiet: true }).background).toBe(c.gray[200]);
    expect(toggleButtonColors(c, { ...idle, selected: true, pressed: true }).background).toBe(c.neutralBackgroundDown);
  });

  it('greys a disabled button out, selected or not, and keeps a quiet one unfilled', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      expect(toggleButtonColors(c, { ...idle, disabled: true })).toEqual({ background: c.disabledBackground, label: c.disabledContent });
      expect(toggleButtonColors(c, { ...idle, selected: true, disabled: true, pressed: true })).toEqual({ background: c.disabledBackground, label: c.disabledContent });
      expect(toggleButtonColors(c, { ...idle, disabled: true, quiet: true })).toEqual({ background: 'transparent', label: c.disabledContent });
    }
  });
});

describe('toggleButtonPadding', () => {
  it('keeps the pressable area at the touch target around a smaller visible button', () => {
    expect(toggleButtonPadding({ height: 30, minTouchTarget: 44 })).toBe(7);
    expect(toggleButtonPadding({ height: 30, minTouchTarget: 48 })).toBe(9);
    expect(toggleButtonPadding({ height: 48, minTouchTarget: 44 })).toBe(0);
  });
});

describe('toggleButtonAccessibility', () => {
  it('is a toggle button that says whether it’s on', () => {
    expect(toggleButtonAccessibility({ selected: true, disabled: false })).toEqual({ role: 'togglebutton', state: { checked: true, disabled: false } });
    expect(toggleButtonAccessibility({ selected: false, disabled: true })).toEqual({ role: 'togglebutton', state: { checked: false, disabled: true } });
  });
});
