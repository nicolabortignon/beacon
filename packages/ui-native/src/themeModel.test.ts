import { colors, typeRamp } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import { buildTheme } from './themeModel';

const ios = { minTouchTarget: 44, systemMono: 'Menlo' };
const fonts = { sans: { 400: 'Switzer-Regular', 700: 'Switzer-Bold' } } as const;

describe('buildTheme', () => {
  it('serves the colours of the chosen scheme and the platform touch target', () => {
    const theme = buildTheme('dark', {}, { minTouchTarget: 48, systemMono: 'monospace' });
    expect(theme.colorScheme).toBe('dark');
    expect(theme.colors).toBe(colors.dark);
    expect(theme.minTouchTarget).toBe(48);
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

  it('returns the same precomputed style object on every call', () => {
    const theme = buildTheme('light', fonts, ios);
    expect(theme.textStyle('title')).toBe(theme.textStyle('title'));
    expect(theme.textStyle('ui', 700)).toBe(theme.textStyle('ui', 700));
    expect(theme.textStyle('ui')).not.toBe(theme.textStyle('ui', 700));
  });
});
