// Pure logic for ProgressCircle and ProgressBar (no React Native runtime imports, so it can be
// unit-tested in Node): sizes, colours, the value and what screen readers hear, the shape of a
// value's arc, the keyframes of the indeterminate motion, and what Reduce Motion changes.

import type { ColorPalette } from '@beacon/tokens';
import { meterFraction, meterThickness, meterValueText, type MeterSize } from './meterModel';

export type ProgressCircleSize = 'S' | 'M' | 'L';
/** The platform spinner's sizes, from before the kit drew Spectrum's circle. */
export type LegacyProgressCircleSize = 'small' | 'large';
/** The bar's thickness, as Meter's: 4 to 10px. */
export type ProgressBarSize = MeterSize;
/** For progress over a photo or a coloured surface, as S2's `staticColor`. */
export type ProgressStaticColor = 'white' | 'black';

/** The label screen readers hear when a screen doesn't give one. */
export const DEFAULT_PROGRESS_LABEL = 'Loading…';

/** Spectrum 2's sizes, from the platform spinner's: small was 20pt (S), large 36pt (closest to M). */
export function progressCircleSize(size: ProgressCircleSize | LegacyProgressCircleSize): ProgressCircleSize {
  if (size === 'small') return 'S';
  if (size === 'large') return 'M';
  return size;
}

export interface ProgressCircleMetrics {
  /** Width and height. */
  readonly diameter: number;
  readonly strokeWidth: number;
  /** The stroke's centre line, inset by half the stroke so it's drawn inside the circle (as S2 does). */
  readonly radius: number;
  readonly circumference: number;
}

/**
 * S2's circle at the touch ("large") scale: 20, 40 and 80px (16, 32 and 64 on desktop, times 1.25),
 * with progress-circle-thickness-small, -medium and -large for mobile (3, 4 and 5px).
 */
export function progressCircleMetrics(size: ProgressCircleSize): ProgressCircleMetrics {
  const [diameter, strokeWidth] = ({ S: [20, 3], M: [40, 4], L: [80, 5] } as const)[size];
  const radius = (diameter - strokeWidth) / 2;
  return { diameter, strokeWidth, radius, circumference: 2 * Math.PI * radius };
}

/** The bar's thickness, shared with Meter so the two look alike. */
export function progressBarThickness(size: ProgressBarSize): number {
  return meterThickness(size);
}

export interface ProgressColors {
  readonly track: string;
  readonly fill: string;
  /** The label and value beside a bar. */
  readonly text: string;
}

/**
 * S2's ProgressCircle: a blue-900 arc on a gray-300 track. With a static colour, Spectrum's
 * transparent overlays instead: 900 for the arc and 300 for the track.
 */
export function progressCircleColors(c: ColorPalette, staticColor?: ProgressStaticColor): ProgressColors {
  return staticColor === undefined ? { track: c.gray[300], fill: c.progressCircleFill, text: c.neutralSubduedContent } : staticColors(c, staticColor);
}

/** S2's ProgressBar: an accent fill on a gray-300 track (the same track as Meter's), or the static overlays. */
export function progressBarColors(c: ColorPalette, staticColor?: ProgressStaticColor): ProgressColors {
  return staticColor === undefined ? { track: c.gray[300], fill: c.accentBackground, text: c.neutralSubduedContent } : staticColors(c, staticColor);
}

function staticColors(c: ColorPalette, staticColor: ProgressStaticColor): ProgressColors {
  return staticColor === 'white'
    ? { track: c.transparentWhite300, fill: c.transparentWhite900, text: c.staticWhite }
    : { track: c.transparentBlack300, fill: c.transparentBlack900, text: c.staticBlack };
}

/**
 * A colour as an opaque colour and an opacity. Overlapping strokes of a translucent colour would
 * darken where they cross, so the indeterminate arcs are drawn opaque and faded as one layer.
 */
export function splitAlpha(color: string): { readonly color: string; readonly opacity: number } {
  const match = /^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/.exec(color);
  if (match === null) return { color, opacity: 1 };
  const [, r, g, b, a] = match;
  return { color: `rgb(${r}, ${g}, ${b})`, opacity: Number(a) };
}

export interface ProgressInput {
  /** Leave it out for progress that isn't known: the indicator is then indeterminate. */
  readonly value?: number;
  readonly minValue?: number;
  readonly maxValue?: number;
  /** Defaults to true without a value. */
  readonly isIndeterminate?: boolean;
  /** The value in words ("3 of 8 photos"); defaults to the percentage. */
  readonly valueLabel?: string;
}

export interface ResolvedProgress {
  readonly isIndeterminate: boolean;
  /** How much of the track is filled, from 0 to 1 (0 when indeterminate). */
  readonly fraction: number;
  readonly minValue: number;
  readonly maxValue: number;
  /** What the indicator says: the percentage or the screen's words. Only the screen's words when indeterminate. */
  readonly valueText: string | undefined;
}

/** The progress to show: indeterminate unless there's a value, clamped to the range. */
export function resolveProgress({ value, minValue = 0, maxValue = 100, isIndeterminate, valueLabel }: ProgressInput): ResolvedProgress {
  const indeterminate = isIndeterminate ?? value === undefined;
  if (indeterminate) return { isIndeterminate: true, fraction: 0, minValue, maxValue, valueText: valueLabel };
  const fraction = meterFraction(value ?? minValue, minValue, maxValue);
  return { isIndeterminate: false, fraction, minValue, maxValue, valueText: meterValueText(fraction, valueLabel) };
}

/**
 * One element for screen readers, with the progressbar role, named by the label. Known progress
 * has the range and the value (as a number and in words); unknown progress is marked busy and has
 * only words, when the screen gives some, as S2's (React Aria's) indeterminate progress bar has no
 * value.
 */
export function progressAccessibility(label: string, progress: ResolvedProgress) {
  const { isIndeterminate, fraction, minValue, maxValue, valueText } = progress;
  const range = maxValue - minValue;
  return {
    accessible: true,
    accessibilityRole: 'progressbar' as const,
    accessibilityLabel: label,
    accessibilityState: { busy: isIndeterminate },
    accessibilityValue: isIndeterminate
      ? valueText !== undefined
        ? { text: valueText }
        : undefined
      : { min: minValue, max: maxValue, now: range > 0 ? minValue + fraction * range : minValue, text: valueText },
  };
}

export interface ArcDash {
  readonly strokeDasharray: readonly [number, number];
  readonly strokeDashoffset: number;
}

/**
 * The dash that draws `fraction` of the circle from 12 o'clock, clockwise (the circle is turned
 * -90°). The gap is longer than the circle, as in S2, so no second dash shows. Nothing at 0: a
 * zero-length dash with round caps would still draw a dot.
 */
export function arcDash(fraction: number, circumference: number): ArcDash | null {
  const clamped = Math.min(1, Math.max(0, Number.isNaN(fraction) ? 0 : fraction));
  if (clamped === 0) return null;
  return { strokeDasharray: [circumference, circumference * 2], strokeDashoffset: circumference * (1 - clamped) };
}

// The indeterminate circle, as S2 1.9.0 animates it (ProgressCircle.tsx): one turn a second on
// cubic-bezier(.6, .1, .3, .9), while the arc grows from 25% of the circle to 80% by 30% of the
// second and shrinks back, on cubic-bezier(.25, .1, .25, 1.3). The head moves; the tail turns.
export const INDETERMINATE_CYCLE_MS = 1000;
const ROTATION_CURVE = [0.6, 0.1, 0.3, 0.9] as const;
const GROWTH_CURVE = [0.25, 0.1, 0.25, 1.3] as const;
const GROWTH_PEAK = 0.3;
export const MIN_ARC = 0.25;
export const MAX_ARC = 0.8;

/**
 * React Native's native driver can turn a view but not change a stroke's dash, so the growing arc
 * is drawn as a few arcs of MIN_ARC, spread between the tail and the head. Each turns by its own
 * amount; where they overlap they read as one. Four keep every gap under MIN_ARC.
 */
export const INDETERMINATE_ARC_COUNT = 4;

/** CSS's cubic-bezier(x1, y1, x2, y2) timing function: how far along the change is at `t` (0–1). */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const coordinate = (p1: number, p2: number, s: number) => 3 * (1 - s) * (1 - s) * s * p1 + 3 * (1 - s) * s * s * p2 + s * s * s;
  return (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    // x(s) rises from 0 to 1, so halve the interval until x(s) is t.
    let low = 0;
    let high = 1;
    let s = t;
    for (let i = 0; i < 40; i++) {
      const x = coordinate(x1, x2, s);
      if (Math.abs(x - t) < 1e-7) break;
      if (x < t) low = s;
      else high = s;
      s = (low + high) / 2;
    }
    return coordinate(y1, y2, s);
  };
}

export interface IndeterminateKeyframes {
  /** Points through one cycle, from 0 to 1, for Animated's interpolate. */
  readonly input: readonly number[];
  /** For each arc, its turn at each point, in degrees: the tail first, the head last. */
  readonly arcDegrees: readonly (readonly number[])[];
  /** How long the whole arc is at each point, as a fraction of the circle (MIN_ARC to MAX_ARC). */
  readonly arcLength: readonly number[];
}

/**
 * S2's indeterminate motion sampled every 25ms, for Animated to interpolate between on the native
 * driver (which can't run an easing curve inside interpolate). One value goes from 0 to 1 every
 * second, linearly; each arc's turn is read off these points.
 */
export function indeterminateKeyframes(steps = 40): IndeterminateKeyframes {
  const rotation = cubicBezier(...ROTATION_CURVE);
  const growth = cubicBezier(...GROWTH_CURVE);
  const input: number[] = [];
  const arcLength: number[] = [];
  const arcDegrees: number[][] = Array.from({ length: INDETERMINATE_ARC_COUNT }, () => []);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    // Grows over the first 30% of the cycle and shrinks over the rest, each on the growth curve.
    const grown = t <= GROWTH_PEAK ? growth(t / GROWTH_PEAK) : 1 - growth((t - GROWTH_PEAK) / (1 - GROWTH_PEAK));
    // The curve overshoots: past 80% is fine, but below 25% the arcs would spread backwards.
    const extra = (MAX_ARC - MIN_ARC) * Math.max(0, grown);
    input.push(t);
    arcLength.push(MIN_ARC + extra);
    arcDegrees.forEach((degrees, arc) => {
      degrees.push(360 * (rotation(t) + (extra * arc) / (INDETERMINATE_ARC_COUNT - 1)));
    });
  }
  return { input, arcDegrees, arcLength };
}

/** What moves in an indeterminate indicator: S2's motion, or with Reduce Motion a still shape that slowly fades in and out. */
export type IndeterminateMotion = 'move' | 'pulse';

/**
 * With Reduce Motion the circle stops turning and the bar stops sliding (playbook §2.6: movement
 * becomes a fade). The shape stays still and its opacity breathes slowly, so it still says "working"
 * without anything moving.
 */
export function indeterminateMotion(reduceMotion: boolean): IndeterminateMotion {
  return reduceMotion ? 'pulse' : 'move';
}

/** One breath of the Reduce Motion pulse: 2 seconds, far below the 3 flashes a second WCAG allows. */
export const PULSE_CYCLE_MS = 2000;
export const PULSE_MIN_OPACITY = 0.4;

/** The pulse's opacity through one cycle, a smooth wave from 1 down to PULSE_MIN_OPACITY and back. */
export function pulseKeyframes(steps = 20): { readonly input: readonly number[]; readonly opacity: readonly number[] } {
  const input: number[] = [];
  const opacity: number[] = [];
  const middle = (1 + PULSE_MIN_OPACITY) / 2;
  const swing = (1 - PULSE_MIN_OPACITY) / 2;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    input.push(t);
    opacity.push(middle + swing * Math.cos(2 * Math.PI * t));
  }
  return { input, opacity };
}

/** The still arc with Reduce Motion: as long as S2's shortest, from 1:30 to 4:30, so it doesn't look like a value. */
export const STILL_ARC = { fraction: MIN_ARC, degrees: 45 } as const;

/**
 * The indeterminate bar, as S2's: a segment 70% of the track long slides from just before the start
 * to just past the end, once a second on ease-in-out (reversed right to left). With Reduce Motion it
 * stays in the middle, clear of both ends, so it doesn't look like a value.
 */
export const INDETERMINATE_SEGMENT = 0.7;

export function indeterminateBarTravel(trackWidth: number, isRTL: boolean): { readonly from: number; readonly to: number; readonly still: number } {
  const segment = trackWidth * INDETERMINATE_SEGMENT;
  const before = -segment;
  const after = trackWidth;
  const still = (trackWidth - segment) / 2;
  return isRTL ? { from: after, to: before, still } : { from: before, to: after, still };
}
