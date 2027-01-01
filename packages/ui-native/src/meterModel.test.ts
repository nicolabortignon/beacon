import { colors } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import { meterAccessibility, meterColors, meterFraction, meterThickness, meterValueText } from './meterModel';

describe('meterFraction', () => {
  it('places the value between the minimum and maximum', () => {
    expect(meterFraction(12, 0, 40)).toBe(0.3);
    expect(meterFraction(75)).toBe(0.75);
    expect(meterFraction(15, 10, 20)).toBe(0.5);
  });

  it('keeps the fill inside the track', () => {
    expect(meterFraction(-5, 0, 40)).toBe(0);
    expect(meterFraction(50, 0, 40)).toBe(1);
  });

  it('shows an empty track when the range is empty or the value is not a number', () => {
    expect(meterFraction(0, 0, 0)).toBe(0);
    expect(meterFraction(3, 5, 5)).toBe(0);
    expect(meterFraction(Number.NaN, 0, 40)).toBe(0);
  });
});

describe('meterValueText', () => {
  it('says the percentage, as Spectrum does, unless the screen gives its own words', () => {
    expect(meterValueText(0.3)).toBe('30%');
    expect(meterValueText(1 / 3)).toBe('33%');
    expect(meterValueText(0.3, '12 of 40')).toBe('12 of 40');
  });
});

describe('meterThickness', () => {
  it('follows Spectrum 2 progress bar thickness for each size', () => {
    expect(meterThickness('S')).toBe(4);
    expect(meterThickness('M')).toBe(6);
    expect(meterThickness('L')).toBe(8);
    expect(meterThickness('XL')).toBe(10);
  });
});

describe('meterColors', () => {
  it('fills with the variant’s visual colour on a gray-300 track, in both schemes', () => {
    for (const scheme of ['light', 'dark'] as const) {
      const c = colors[scheme];
      expect(meterColors(c, 'informative')).toEqual({ track: c.gray[300], fill: c.informativeVisual });
      expect(meterColors(c, 'positive').fill).toBe(c.positiveVisual);
      expect(meterColors(c, 'notice').fill).toBe(c.noticeVisual);
      expect(meterColors(c, 'negative').fill).toBe(c.negativeVisual);
    }
  });
});

describe('meterAccessibility', () => {
  it('is one element named by the label, with the range and what the value means', () => {
    expect(meterAccessibility({ label: 'Acknowledged', value: 12, minValue: 0, maxValue: 40, valueText: '12 of 40' })).toEqual({
      accessible: true,
      accessibilityRole: 'progressbar',
      accessibilityLabel: 'Acknowledged',
      accessibilityValue: { min: 0, max: 40, now: 12, text: '12 of 40' },
    });
  });

  it('reports the value inside the range, as the fill shows it', () => {
    const { accessibilityValue } = meterAccessibility({ label: 'Storage', value: 120, minValue: 0, maxValue: 100, valueText: '100%' });
    expect(accessibilityValue.now).toBe(100);
  });
});
