import { colors } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import {
  INDETERMINATE_ARC_COUNT,
  MAX_ARC,
  MIN_ARC,
  PULSE_MIN_OPACITY,
  arcDash,
  cubicBezier,
  indeterminateBarTravel,
  indeterminateKeyframes,
  indeterminateMotion,
  progressAccessibility,
  progressBarColors,
  progressBarThickness,
  progressCircleColors,
  progressCircleMetrics,
  progressCircleSize,
  pulseKeyframes,
  resolveProgress,
  splitAlpha,
} from './progressModel';

const light = colors.light;

describe('progressCircleSize', () => {
  it('keeps Spectrum 2 sizes and maps the platform spinner’s old ones', () => {
    expect(progressCircleSize('L')).toBe('L');
    expect(progressCircleSize('small')).toBe('S');
    expect(progressCircleSize('large')).toBe('M');
  });
});

describe('progressCircleMetrics', () => {
  it('uses S2’s sizes at the touch scale, with the mobile stroke thicknesses', () => {
    expect(progressCircleMetrics('S')).toMatchObject({ diameter: 20, strokeWidth: 3 });
    expect(progressCircleMetrics('M')).toMatchObject({ diameter: 40, strokeWidth: 4 });
    expect(progressCircleMetrics('L')).toMatchObject({ diameter: 80, strokeWidth: 5 });
  });

  it('draws the stroke inside the circle, so it isn’t clipped', () => {
    const { diameter, strokeWidth, radius, circumference } = progressCircleMetrics('M');
    expect(radius + strokeWidth / 2).toBe(diameter / 2);
    expect(circumference).toBeCloseTo(2 * Math.PI * 18);
  });
});

describe('progress colours', () => {
  it('draws S2’s circle: a blue-900 arc on a gray-300 track', () => {
    expect(progressCircleColors(light)).toMatchObject({ track: light.gray[300], fill: light.progressCircleFill });
    expect(progressCircleColors(colors.dark).fill).toBe(colors.dark.progressCircleFill);
  });

  it('fills the bar with the accent on the same track as Meter', () => {
    expect(progressBarColors(light)).toEqual({ track: light.gray[300], fill: light.accentBackground, text: light.neutralSubduedContent });
  });

  it('uses the transparent overlays over a photo or a coloured surface', () => {
    expect(progressCircleColors(light, 'white')).toEqual({ track: light.transparentWhite300, fill: light.transparentWhite900, text: light.staticWhite });
    expect(progressBarColors(light, 'black')).toEqual({ track: light.transparentBlack300, fill: light.transparentBlack900, text: light.staticBlack });
  });
});

describe('splitAlpha', () => {
  it('separates a translucent colour into an opaque colour and its opacity', () => {
    expect(splitAlpha('rgba(255, 255, 255, 0.8)')).toEqual({ color: 'rgb(255, 255, 255)', opacity: 0.8 });
  });

  it('leaves opaque colours alone', () => {
    expect(splitAlpha('rgb(59, 99, 251)')).toEqual({ color: 'rgb(59, 99, 251)', opacity: 1 });
  });
});

describe('progressBarThickness', () => {
  it('matches Meter’s thickness, so the two bars look alike', () => {
    expect(['S', 'M', 'L', 'XL'].map((size) => progressBarThickness(size as 'S'))).toEqual([4, 6, 8, 10]);
  });
});

describe('resolveProgress', () => {
  it('is indeterminate without a value, so existing spinners keep working', () => {
    expect(resolveProgress({})).toEqual({ isIndeterminate: true, fraction: 0, minValue: 0, maxValue: 100, valueText: undefined });
  });

  it('shows a value as a fraction of the range, with the percentage as its text', () => {
    expect(resolveProgress({ value: 40 })).toMatchObject({ isIndeterminate: false, fraction: 0.4, valueText: '40%' });
    expect(resolveProgress({ value: 3, minValue: 0, maxValue: 8, valueLabel: '3 of 8 photos' })).toMatchObject({
      fraction: 0.375,
      valueText: '3 of 8 photos',
    });
  });

  it('clamps values outside the range', () => {
    expect(resolveProgress({ value: 140 }).fraction).toBe(1);
    expect(resolveProgress({ value: -3 }).fraction).toBe(0);
  });

  it('stays indeterminate when asked, even with a value', () => {
    expect(resolveProgress({ value: 40, isIndeterminate: true })).toMatchObject({ isIndeterminate: true, fraction: 0 });
  });

  it('starts empty when asked to be determinate before there is a value', () => {
    expect(resolveProgress({ isIndeterminate: false })).toMatchObject({ isIndeterminate: false, fraction: 0, valueText: '0%' });
  });
});

describe('progressAccessibility', () => {
  it('gives known progress the range, the value and the value in words', () => {
    expect(progressAccessibility('Uploading photo', resolveProgress({ value: 3, maxValue: 8, valueLabel: '3 of 8' }))).toEqual({
      accessible: true,
      accessibilityRole: 'progressbar',
      accessibilityLabel: 'Uploading photo',
      accessibilityState: { busy: false },
      accessibilityValue: { min: 0, max: 8, now: 3, text: '3 of 8' },
    });
  });

  it('keeps the value inside the range for screen readers too', () => {
    expect(progressAccessibility('Uploading', resolveProgress({ value: 250 })).accessibilityValue).toMatchObject({ now: 100, text: '100%' });
    expect(progressAccessibility('Uploading', resolveProgress({ value: Number.NaN })).accessibilityValue).toMatchObject({ now: 0 });
  });

  it('marks unknown progress busy, with no numbers, and words only when the screen gives some', () => {
    const loading = progressAccessibility('Loading your profile', resolveProgress({}));
    expect(loading.accessibilityState).toEqual({ busy: true });
    expect(loading.accessibilityValue).toBeUndefined();
    expect(progressAccessibility('Uploading', resolveProgress({ valueLabel: 'Preparing 3 photos' })).accessibilityValue).toEqual({
      text: 'Preparing 3 photos',
    });
  });
});

describe('arcDash', () => {
  it('draws the value’s share of the circle', () => {
    expect(arcDash(0.25, 100)).toEqual({ strokeDasharray: [100, 200], strokeDashoffset: 75 });
    expect(arcDash(1, 100)?.strokeDashoffset).toBe(0);
  });

  it('draws nothing at 0, where round caps would leave a dot', () => {
    expect(arcDash(0, 100)).toBeNull();
    expect(arcDash(Number.NaN, 100)).toBeNull();
  });

  it('never draws more than the whole circle', () => {
    expect(arcDash(1.5, 100)?.strokeDashoffset).toBe(0);
  });
});

describe('cubicBezier', () => {
  it('follows CSS timing functions', () => {
    const ease = cubicBezier(0.25, 0.1, 0.25, 1);
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    // CSS's `ease` is about 80% of the way at half time.
    expect(ease(0.5)).toBeCloseTo(0.8024, 3);
    expect(cubicBezier(0, 0, 1, 1)(0.3)).toBeCloseTo(0.3, 5);
  });

  it('overshoots when the curve does', () => {
    const overshoot = cubicBezier(0.25, 0.1, 0.25, 1.3);
    expect(Math.max(...[0.6, 0.7, 0.8, 0.9].map(overshoot))).toBeGreaterThan(1);
  });
});

describe('indeterminateKeyframes', () => {
  const frames = indeterminateKeyframes();

  it('samples one second every 25ms, with a point at the arc’s longest', () => {
    expect(frames.input).toHaveLength(41);
    expect(frames.input[12]).toBeCloseTo(0.3);
    expect(frames.arcDegrees).toHaveLength(INDETERMINATE_ARC_COUNT);
  });

  it('grows the arc from 25% of the circle to 80% by 30% of the cycle and back', () => {
    expect(frames.arcLength[0]).toBeCloseTo(MIN_ARC);
    expect(frames.arcLength[12]).toBeCloseTo(MAX_ARC);
    expect(frames.arcLength[40]).toBeCloseTo(MIN_ARC);
  });

  it('turns once a cycle, ending where it started so the loop is seamless', () => {
    const tail = frames.arcDegrees[0] ?? [];
    expect(tail[0]).toBe(0);
    expect(tail[40]).toBeCloseTo(360);
    frames.arcDegrees.forEach((degrees) => expect((degrees[40] ?? 0) - 360).toBeCloseTo(degrees[0] ?? 0));
  });

  it('puts the head where the arc ends, with no gap between the arcs', () => {
    frames.input.forEach((_, i) => {
      const turns = frames.arcDegrees.map((degrees) => (degrees[i] ?? 0) / 360);
      const head = turns[turns.length - 1] ?? 0;
      const tail = turns[0] ?? 0;
      expect(head - tail + MIN_ARC).toBeCloseTo(frames.arcLength[i] ?? 0);
      for (let arc = 1; arc < turns.length; arc++) {
        expect((turns[arc] ?? 0) - (turns[arc - 1] ?? 0)).toBeLessThanOrEqual(MIN_ARC);
      }
    });
  });
});

describe('Reduce Motion', () => {
  it('swaps the movement for a slow pulse', () => {
    expect(indeterminateMotion(false)).toBe('move');
    expect(indeterminateMotion(true)).toBe('pulse');
  });

  it('fades smoothly between full and PULSE_MIN_OPACITY, starting and ending fully visible', () => {
    const { input, opacity } = pulseKeyframes();
    expect(input).toHaveLength(opacity.length);
    expect(opacity[0]).toBe(1);
    expect(opacity[opacity.length - 1]).toBeCloseTo(1);
    expect(Math.min(...opacity)).toBeCloseTo(PULSE_MIN_OPACITY);
  });
});

describe('indeterminateBarTravel', () => {
  it('slides the segment from just before the start to just past the end', () => {
    expect(indeterminateBarTravel(200, false)).toEqual({ from: -140, to: 200, still: 30 });
  });

  it('slides the other way right to left, and keeps the still segment centred', () => {
    expect(indeterminateBarTravel(200, true)).toEqual({ from: 200, to: -140, still: 30 });
  });
});
