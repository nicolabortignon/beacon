import { colors } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import { buttonColors, pressInScale, type ButtonVariant } from './buttonStyle';

const light = colors.light;
const dark = colors.dark;
const idle = { pressed: false, disabled: false };
const pressed = { pressed: true, disabled: false };

describe('buttonColors', () => {
  it('fills accent and negative buttons with their colour and a static white label', () => {
    expect(buttonColors(light, 'accent', 'fill', idle)).toEqual({
      background: light.accentBackground,
      border: light.accentBackground,
      label: light.staticWhite,
    });
    expect(buttonColors(dark, 'negative', 'fill', idle)).toMatchObject({ background: dark.negativeBackground, label: dark.staticWhite });
  });

  it('fills primary buttons with the neutral colour and an inverse label', () => {
    expect(buttonColors(light, 'primary', 'fill', idle)).toMatchObject({ background: light.neutralBackground, label: light.gray[25] });
    expect(buttonColors(dark, 'primary', 'fill', idle)).toMatchObject({ background: dark.neutralBackground, label: dark.gray[25] });
  });

  it('moves to the next colour step when pressed', () => {
    expect(buttonColors(light, 'accent', 'fill', pressed).background).toBe(light.accentBackgroundDown);
    expect(buttonColors(light, 'primary', 'fill', pressed).background).toBe(light.neutralBackgroundDown);
    expect(buttonColors(light, 'secondary', 'fill', pressed).background).toBe(light.gray[200]);
    expect(buttonColors(light, 'negative', 'fill', pressed).background).toBe(light.negativeBackgroundDown);
  });

  it('draws outline buttons on a transparent background with a variant border', () => {
    expect(buttonColors(light, 'secondary', 'outline', idle)).toEqual({
      background: 'transparent',
      border: light.border,
      label: light.neutralContent,
    });
    expect(buttonColors(light, 'accent', 'outline', idle)).toEqual({
      background: 'transparent',
      border: light.accentBackground,
      label: light.accentContent,
    });
    expect(buttonColors(light, 'accent', 'outline', pressed).background).toBe(light.accentSubtleBackground);
  });

  it('uses the disabled colours for every variant, ignoring presses', () => {
    const variants: ButtonVariant[] = ['accent', 'primary', 'secondary', 'negative'];
    for (const variant of variants) {
      expect(buttonColors(light, variant, 'fill', { pressed: true, disabled: true })).toEqual({
        background: light.disabledBackground,
        border: light.disabledBackground,
        label: light.disabledContent,
      });
      expect(buttonColors(light, variant, 'outline', { pressed: false, disabled: true })).toEqual({
        background: 'transparent',
        border: light.disabledBorder,
        label: light.disabledContent,
      });
    }
  });
});

describe('pressInScale', () => {
  it('pushes the button 2px away using perspective max(height, width / 3, 24)', () => {
    expect(pressInScale({ width: 120, height: 48 })).toBeCloseTo(48 / 50);
    expect(pressInScale({ width: 360, height: 48 })).toBeCloseTo(120 / 122);
    expect(pressInScale({ width: 30, height: 20 })).toBeCloseTo(24 / 26);
  });

  it('uses a small default before the button has been measured', () => {
    expect(pressInScale(null)).toBe(0.97);
  });
});
