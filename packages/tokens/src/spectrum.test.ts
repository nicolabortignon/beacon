import { describe, expect, it } from 'vitest';
import {
  baseHeight,
  borderWidth,
  colors,
  controlSize,
  cornerRadius,
  focusRing,
  fontSize,
  fontWeight,
  lineHeight,
  opacity,
  radioSelectionIndicator,
  shadows,
  spacing,
  switchControlWidth,
} from './generated/spectrum';

const CSS_COLOR = /^rgba?\(\d{1,3}, \d{1,3}, \d{1,3}(, (0|1|0?\.\d+))?\)$/;

describe('generated Spectrum tokens', () => {
  it('has spacing-100 = 8 and the rest of the spacing scale', () => {
    expect(spacing[100]).toBe(8);
    expect(Object.values(spacing)).toEqual([1, 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 64, 80, 96]);
  });

  it('has numeric font sizes for both scales, larger on mobile', () => {
    expect(fontSize.desktop[100]).toBe(14);
    expect(fontSize.mobile[100]).toBe(17);
    expect(Object.keys(fontSize.mobile)).toEqual(Object.keys(fontSize.desktop));
    expect(Object.keys(lineHeight.desktop)).toEqual(Object.keys(fontSize.desktop));
    expect(Object.keys(lineHeight.mobile)).toEqual(Object.keys(fontSize.desktop));
    const desktopSizes = Object.values(fontSize.desktop);
    const mobileSizes = Object.values(fontSize.mobile);
    desktopSizes.forEach((size, index) => {
      expect(typeof size).toBe('number');
      expect(mobileSizes[index]).toBeGreaterThan(size);
    });
  });

  it('has the shared checkbox and radio sizes for both scales, and the radio’s selection dot', () => {
    expect(controlSize.desktop).toEqual({ extraSmall: 12, small: 14, medium: 16, large: 18, extraLarge: 20 });
    expect(controlSize.mobile).toEqual({ extraSmall: 12, small: 18, medium: 20, large: 23, extraLarge: 25 });
    expect(radioSelectionIndicator).toBe(4);
  });

  it('has the switch track widths for both scales, wider than the track is tall', () => {
    expect(switchControlWidth.desktop).toEqual({ small: 22, medium: 26, large: 30, extraLarge: 34 });
    expect(switchControlWidth.mobile).toEqual({ small: 30, medium: 34, large: 38, extraLarge: 46 });
    expect(switchControlWidth.mobile.medium).toBeGreaterThan(controlSize.mobile.medium);
  });

  it('has the opacity for disabled content that isn’t text', () => {
    expect(opacity.disabled).toBe(0.3);
  });

  it('defines the same colour roles for light and dark', () => {
    expect(Object.keys(colors.dark)).toEqual(Object.keys(colors.light));
    expect(Object.keys(colors.dark.gray)).toEqual(['25', '50', '75', '100', '200', '300', '400', '500', '600', '700', '800', '900', '1000']);
  });

  it('resolves every colour to a CSS colour string', () => {
    for (const palette of [colors.light, colors.dark]) {
      const { gray, ...roles } = palette;
      for (const value of [...Object.values(roles), ...Object.values(gray)]) {
        expect(value).toMatch(CSS_COLOR);
      }
    }
  });

  it('maps semantic roles to the Spectrum aliases per scheme', () => {
    expect(colors.light.backgroundBase).toBe(colors.light.gray[25]);
    expect(colors.dark.backgroundBase).toBe(colors.dark.gray[25]);
    expect(colors.light.backgroundBase).not.toBe(colors.dark.backgroundBase);
    expect(colors.dark.backgroundLayer2).toBe(colors.dark.gray[75]);
    expect(colors.light.bodyText).toBe(colors.light.gray[800]);
    expect(colors.light.headingText).toBe(colors.light.gray[900]);
    // Accent is Spectrum blue: blue-900 in light, blue-800 in dark.
    expect(colors.light.accentBackground).toBe('rgb(59, 99, 251)');
    expect(colors.dark.accentBackground).toBe('rgb(64, 105, 253)');
    expect(colors.light.disabledContent).toBe(colors.light.gray[400]);
  });

  it('defines Beacon border roles on the gray scale (Spectrum has no semantic border token)', () => {
    for (const scheme of ['light', 'dark'] as const) {
      expect(colors[scheme].border).toBe(colors[scheme].gray[300]);
      expect(colors[scheme].borderStrong).toBe(colors[scheme].gray[800]);
    }
  });

  it('has S2’s ProgressCircle arc: blue-900 in both schemes, not the accent background', () => {
    expect(colors.light.progressCircleFill).toBe(colors.light.accentBackground);
    expect(colors.dark.progressCircleFill).toBe('rgb(86, 129, 255)');
    expect(colors.dark.progressCircleFill).not.toBe(colors.dark.accentBackground);
  });

  it('has the transparent overlays for static colours: the same in both schemes, more opaque at each step', () => {
    const alpha = (value: string) => Number(/, ([\d.]+)\)$/.exec(value)?.[1]);
    for (const tone of ['White', 'Black'] as const) {
      const steps = ([100, 300, 400, 900] as const).map((step) => `transparent${tone}${step}` as const);
      expect(steps.map((role) => colors.dark[role])).toEqual(steps.map((role) => colors.light[role]));
      const alphas = steps.map((role) => alpha(colors.light[role]));
      expect(alphas).toEqual([...alphas].sort((a, b) => a - b));
      expect(alphas[3]).toBe(0.8);
    }
    expect(colors.light.transparentWhite300).toBe('rgba(255, 255, 255, 0.16)');
    expect(colors.light.transparentBlack300).toBe('rgba(0, 0, 0, 0.16)');
  });

  it('reads weights, radii, borders, the focus ring and control heights as numbers', () => {
    expect(fontWeight).toEqual({ light: 300, regular: 400, medium: 500, bold: 700, extraBold: 800, black: 900 });
    expect(cornerRadius).toEqual({ none: 0, small: 4, medium: 8, large: 10, extraLarge: 16 });
    expect(borderWidth).toEqual({ 100: 1, 200: 2, 400: 4 });
    expect(focusRing).toEqual({ thickness: 2, gap: 2 });
    expect(baseHeight.desktop.medium).toBe(32);
    expect(baseHeight.mobile.medium).toBe(40);
  });

  it('resolves drop shadows into numeric layers per scheme', () => {
    expect(shadows.light.elevated).toHaveLength(3);
    for (const layer of [...shadows.light.elevated, ...shadows.dark.dragged]) {
      expect(layer).toEqual({
        x: expect.any(Number),
        y: expect.any(Number),
        blur: expect.any(Number),
        spread: expect.any(Number),
        color: expect.stringMatching(CSS_COLOR),
      });
    }
    // Dark shadows are stronger than light ones.
    expect(shadows.dark.elevated[0]?.color).not.toBe(shadows.light.elevated[0]?.color);
  });
});
