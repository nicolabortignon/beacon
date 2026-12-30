import { describe, expect, it } from 'vitest';
import { fontSize, lineHeight } from './generated/spectrum';
import { typeRamp, typeRules, type TypeStyle } from './typography';

const scales = ['desktop', 'mobile'] as const;
const stylesOf = (scale: (typeof scales)[number]): [string, TypeStyle][] => Object.entries(typeRamp[scale]);

describe('Beacon type ramp', () => {
  it('uses Switzer only at 14px and above', () => {
    for (const scale of scales) {
      const sans = stylesOf(scale).filter(([, style]) => style.font === 'sans');
      expect(sans.length).toBeGreaterThan(0);
      for (const [name, style] of sans) {
        expect(style.fontSize, `${scale} ${name}`).toBeGreaterThanOrEqual(typeRules.sansMinimum);
      }
    }
  });

  it('uses Geist Mono only at 11–12px, never 13px and never below 11px', () => {
    for (const scale of scales) {
      for (const [name, style] of stylesOf(scale)) {
        expect(style.fontSize, `${scale} ${name}`).toBeGreaterThanOrEqual(typeRules.minimum);
        expect(style.fontSize, `${scale} ${name}`).not.toBe(13);
        if (style.font === 'mono') expect(style.fontSize, `${scale} ${name}`).toBeLessThanOrEqual(typeRules.monoMaximum);
      }
    }
  });

  it('keeps metadata, helper text and code at fixed sizes on both scales', () => {
    expect(typeRamp.mobile.meta).toEqual({ font: 'mono', fontSize: 12, lineHeight: 16, fontWeight: 400, letterSpacing: 0 });
    expect(typeRamp.mobile.metaStrong).toEqual({ font: 'mono', fontSize: 12, lineHeight: 16, fontWeight: 500, letterSpacing: 0 });
    expect(typeRamp.mobile.metaSmall).toEqual({ font: 'mono', fontSize: 11, lineHeight: 14, fontWeight: 400, letterSpacing: 0 });
    expect(typeRamp.mobile.code).toEqual({ font: 'mono', fontSize: 12, lineHeight: 18, fontWeight: 400, letterSpacing: 0 });
    for (const [name, style] of stylesOf('mobile')) {
      if (style.font === 'mono') expect(typeRamp.desktop[name as keyof typeof typeRamp.desktop]).toEqual(style);
    }
  });

  it('takes Switzer sizes and line heights from the Spectrum desktop and mobile tokens', () => {
    expect(typeRamp.desktop.ui).toMatchObject({ fontSize: fontSize.desktop[100], lineHeight: lineHeight.desktop[100] });
    expect(typeRamp.mobile.ui).toMatchObject({ fontSize: fontSize.mobile[100], lineHeight: lineHeight.mobile[100] });
    expect(typeRamp.desktop.heading).toMatchObject({ fontSize: 22, lineHeight: 26 });
    expect(typeRamp.mobile.heading).toMatchObject({ fontSize: 27, lineHeight: 32 });
    expect(typeRamp.mobile.title).toMatchObject({ fontSize: 19, lineHeight: 24 });
    expect(typeRamp.mobile.bodySm).toMatchObject({ fontSize: 17, lineHeight: 25.5 });
  });

  it('gives body text a 1.5 line height', () => {
    for (const scale of scales) {
      for (const name of ['bodyLg', 'body', 'bodySm'] as const) {
        const style = typeRamp[scale][name];
        expect(style.lineHeight).toBe(style.fontSize * 1.5);
      }
    }
  });

  it('uses ExtraBold headings, Bold titles and Regular body text', () => {
    const weightsOf = (prefix: string) =>
      stylesOf('mobile')
        .filter(([name]) => name.startsWith(prefix))
        .map(([, style]) => style.fontWeight);
    expect(weightsOf('heading')).toEqual([800, 800, 800, 800, 800, 800]);
    expect(weightsOf('title')).toEqual([700, 700, 700, 700]);
    expect(weightsOf('body')).toEqual([400, 400, 400]);
  });

  it('defines the same styles for both scales', () => {
    expect(Object.keys(typeRamp.mobile)).toEqual(Object.keys(typeRamp.desktop));
  });
});
