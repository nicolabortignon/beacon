import { typeRamp } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import { fontStyle, type FontFamilies } from './fontStyle';

const loaded: FontFamilies = {
  sans: { 400: 'Switzer-Regular', 700: 'Switzer-Bold', 800: 'Switzer-Extrabold' },
  mono: { 400: 'GeistMono-Regular', 500: 'GeistMono-Medium' },
};
const ramp = typeRamp.mobile;

describe('fontStyle', () => {
  it('uses the registered family for the weight and leaves fontWeight unset', () => {
    expect(fontStyle(ramp.heading, loaded, 'Menlo')).toEqual({ fontFamily: 'Switzer-Extrabold' });
    expect(fontStyle(ramp.meta, loaded, 'Menlo')).toEqual({ fontFamily: 'GeistMono-Regular' });
  });

  it('picks the family for an overridden weight', () => {
    expect(fontStyle(ramp.ui, loaded, 'Menlo', 700)).toEqual({ fontFamily: 'Switzer-Bold' });
  });

  it('falls back to the system font with a numeric weight when the weight is not bundled', () => {
    // Medium Switzer isn't in `loaded`.
    expect(fontStyle(ramp.detail, loaded, 'Menlo')).toEqual({ fontFamily: undefined, fontWeight: '500' });
  });

  it('falls back to the platform monospace font for mono styles', () => {
    expect(fontStyle(ramp.metaSmall, {}, 'monospace')).toEqual({ fontFamily: 'monospace', fontWeight: '400' });
    expect(fontStyle(ramp.code, { sans: loaded.sans }, 'Menlo', 700)).toEqual({ fontFamily: 'Menlo', fontWeight: '700' });
  });
});
