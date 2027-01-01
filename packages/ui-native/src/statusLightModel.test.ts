import { colors } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import { statusLightColors, statusLightDot } from './statusLightModel';

describe('statusLightColors', () => {
  it('colours the light with the variant’s visual colour and keeps the label neutral, in both schemes', () => {
    for (const scheme of ['light', 'dark'] as const) {
      const c = colors[scheme];
      expect(statusLightColors(c, 'positive')).toEqual({ light: c.positiveVisual, label: c.neutralContent });
      expect(statusLightColors(c, 'informative').light).toBe(c.informativeVisual);
      expect(statusLightColors(c, 'notice').light).toBe(c.noticeVisual);
      expect(statusLightColors(c, 'negative').light).toBe(c.negativeVisual);
    }
  });

  it('subdues the label of a neutral light, as Spectrum 2 does (gray-600)', () => {
    const c = colors.light;
    expect(statusLightColors(c, 'neutral')).toEqual({ light: c.neutralVisual, label: c.gray[600] });
  });
});

describe('statusLightDot', () => {
  it('follows Spectrum 2 sizes', () => {
    expect(statusLightDot('S', 20).size).toBe(8);
    expect(statusLightDot('M', 20).size).toBe(10);
    expect(statusLightDot('L', 20).size).toBe(12);
    expect(statusLightDot('XL', 20).size).toBe(14);
  });

  it('centres the light on the label’s first line, whatever the line height', () => {
    expect(statusLightDot('M', 20).marginTop).toBe(5);
    expect(statusLightDot('M', 25).marginTop).toBe(7.5);
    expect(statusLightDot('XL', 10).marginTop).toBe(0);
  });
});
