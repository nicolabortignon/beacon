import { colors, typeRamp } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import { contrastRatio } from './contrast';
import { fieldBorderColor, fieldHelp, fieldHelpColor, fieldPadding } from './fieldModel';

const schemes = ['light', 'dark'] as const;
const idle = { focused: false, hovered: false, invalid: false, disabled: false };

describe('fieldBorderColor', () => {
  it('follows S2: gray-300, gray-400 under a pointer, gray-900 with focus', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      expect(fieldBorderColor(c, idle)).toBe(c.gray[300]);
      expect(fieldBorderColor(c, { ...idle, hovered: true })).toBe(c.gray[400]);
      expect(fieldBorderColor(c, { ...idle, focused: true })).toBe(c.gray[900]);
      expect(fieldBorderColor(c, { ...idle, focused: true, hovered: true })).toBe(c.gray[900]);
    }
  });

  it('turns negative when invalid, a step darker under a pointer or with focus', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      expect(fieldBorderColor(c, { ...idle, invalid: true })).toBe(c.negativeBorder);
      expect(fieldBorderColor(c, { ...idle, invalid: true, hovered: true })).toBe(c.negativeBorderFocus);
      expect(fieldBorderColor(c, { ...idle, invalid: true, focused: true })).toBe(c.negativeBorderFocus);
    }
  });

  it('uses the disabled border when disabled, whatever else', () => {
    const c = colors.light;
    expect(fieldBorderColor(c, { focused: true, hovered: true, invalid: true, disabled: true })).toBe(c.disabledBorder);
  });

  it('keeps the focused and invalid borders at least 3:1 against the field, in both schemes (WCAG 1.4.11)', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      for (const state of [{ ...idle, focused: true }, { ...idle, invalid: true }, { ...idle, invalid: true, focused: true }]) {
        expect(contrastRatio(fieldBorderColor(c, state), c.backgroundBase), `${scheme} ${JSON.stringify(state)}`).toBeGreaterThanOrEqual(3);
      }
    }
  });
});

describe('fieldPadding', () => {
  const { lineHeight } = typeRamp.mobile.ui;

  it('pads 3/8 of the height across (S2 edge-to-text) and centres one line down, on both platforms', () => {
    expect(fieldPadding(44, lineHeight, 2)).toEqual({ horizontal: 16.5, vertical: 9 });
    expect(fieldPadding(48, lineHeight, 2)).toEqual({ horizontal: 18, vertical: 11 });
  });

  it('fills the field exactly: border, padding and one line make the height', () => {
    for (const height of [44, 48]) {
      const { vertical } = fieldPadding(height, lineHeight, 2);
      expect(2 * 2 + 2 * vertical + lineHeight).toBe(height);
    }
  });

  it('never pads by a negative amount when the text is taller than the field', () => {
    expect(fieldPadding(20, 30, 2).vertical).toBe(0);
  });
});

describe('fieldHelp', () => {
  it('shows the error message in place of the description', () => {
    expect(fieldHelp('Up to 200 characters', 'Enter a title')).toEqual({ text: 'Enter a title', invalid: true });
  });

  it('shows the description when there is no error', () => {
    expect(fieldHelp('Up to 200 characters', undefined)).toEqual({ text: 'Up to 200 characters', invalid: false });
    expect(fieldHelp('Up to 200 characters', '  ')).toEqual({ text: 'Up to 200 characters', invalid: false });
  });

  it('shows nothing without either', () => {
    expect(fieldHelp(undefined, null)).toBeNull();
    expect(fieldHelp('', '')).toBeNull();
  });
});

describe('fieldHelpColor', () => {
  it('uses neutral-subdued for help, negative for errors, and the disabled colour when disabled', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      expect(fieldHelpColor(c, { invalid: false, disabled: false })).toBe(c.neutralSubduedContent);
      expect(fieldHelpColor(c, { invalid: true, disabled: false })).toBe(c.negativeContent);
      expect(fieldHelpColor(c, { invalid: true, disabled: true })).toBe(c.disabledContent);
    }
  });

  it('keeps help and error text at least 4.5:1 against the page, in both schemes', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      for (const invalid of [false, true]) {
        expect(contrastRatio(fieldHelpColor(c, { invalid, disabled: false }), c.backgroundBase), `${scheme} invalid=${invalid}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
