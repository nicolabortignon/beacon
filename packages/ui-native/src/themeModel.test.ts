import { TYPE_WEIGHTS, colors, controlSize, shadows, typeRamp, type TypeStyleName } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import { buildTheme, resolveColorScheme } from './themeModel';

const ios = { minTouchTarget: 44, systemMono: 'Menlo' };
const fonts = { sans: { 400: 'Switzer-Regular', 700: 'Switzer-Bold' } } as const;

describe('buildTheme', () => {
  it('serves the colours of the chosen scheme and the platform touch target', () => {
    const theme = buildTheme('dark', {}, { minTouchTarget: 48, systemMono: 'monospace' });
    expect(theme.colorScheme).toBe('dark');
    expect(theme.colors).toBe(colors.dark);
    expect(theme.minTouchTarget).toBe(48);
  });

  it('serves the mobile control sizes, the disabled opacity and the scheme’s shadows', () => {
    const theme = buildTheme('dark', {}, ios);
    expect(theme.controlSize).toBe(controlSize.mobile);
    expect(theme.radioSelectionIndicator).toBe(4);
    expect(theme.opacity.disabled).toBe(0.3);
    expect(theme.shadows).toBe(shadows.dark);
  });

  it('builds text styles from the mobile type ramp and the loaded fonts', () => {
    const theme = buildTheme('light', fonts, ios);
    expect(theme.textStyle('bodySm')).toEqual({
      fontFamily: 'Switzer-Regular',
      fontSize: typeRamp.mobile.bodySm.fontSize,
      lineHeight: typeRamp.mobile.bodySm.lineHeight,
      letterSpacing: 0,
    });
    expect(theme.textStyle('ui', 700)).toMatchObject({ fontFamily: 'Switzer-Bold', fontSize: typeRamp.mobile.ui.fontSize });
    expect(theme.textStyle('meta')).toMatchObject({ fontFamily: 'Menlo', fontWeight: '400', fontSize: 12 });
  });

  it('has a style for every ramp style at every weight in TYPE_WEIGHTS', () => {
    const theme = buildTheme('light', fonts, ios);
    for (const name of Object.keys(typeRamp.mobile) as TypeStyleName[]) {
      for (const weight of TYPE_WEIGHTS) {
        expect(theme.textStyle(name, weight), `${name} ${weight}`).toMatchObject({ fontSize: typeRamp.mobile[name].fontSize });
      }
    }
  });

  it('returns the same precomputed style object on every call', () => {
    const theme = buildTheme('light', fonts, ios);
    expect(theme.textStyle('title')).toBe(theme.textStyle('title'));
    expect(theme.textStyle('ui', 700)).toBe(theme.textStyle('ui', 700));
    expect(theme.textStyle('ui')).not.toBe(theme.textStyle('ui', 700));
  });
});

describe('resolveColorScheme', () => {
  it('uses the person\'s chosen theme over the device setting', () => {
    expect(resolveColorScheme('dark', 'light')).toBe('dark');
    expect(resolveColorScheme('light', 'dark')).toBe('light');
  });

  it('follows the device when nothing is chosen (System)', () => {
    expect(resolveColorScheme(undefined, 'dark')).toBe('dark');
    expect(resolveColorScheme(undefined, 'light')).toBe('light');
  });

  it('falls back to light when the device doesn\'t say', () => {
    expect(resolveColorScheme(undefined, null)).toBe('light');
    expect(resolveColorScheme(undefined, undefined)).toBe('light');
  });
});
