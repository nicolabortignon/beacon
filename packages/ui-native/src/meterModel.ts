// Pure Meter logic (no React Native runtime imports, so it can be unit-tested in Node).

import type { ColorPalette } from '@beacon/tokens';

/** Spectrum 2 meter variants: informative by default; the others when the amount is good, a warning or bad. */
export type MeterVariant = 'informative' | 'positive' | 'notice' | 'negative';

export type MeterSize = 'S' | 'M' | 'L' | 'XL';

/** How far along the track the fill goes, from 0 to 1. An empty range or a missing value shows an empty track. */
export function meterFraction(value: number, minValue = 0, maxValue = 100): number {
  const range = maxValue - minValue;
  if (!(range > 0) || Number.isNaN(value)) return 0;
  return Math.min(1, Math.max(0, (value - minValue) / range));
}

/** What the meter says beside its label: the screen's own words ("12 of 40"), else the percentage. */
export function meterValueText(fraction: number, valueLabel?: string): string {
  return valueLabel ?? `${Math.round(fraction * 100)}%`;
}

/** Spectrum 2 progress bar thickness (progress-bar-thickness-small to -extra-large). */
export function meterThickness(size: MeterSize): number {
  switch (size) {
    case 'S':
      return 4;
    case 'M':
      return 6;
    case 'L':
      return 8;
    case 'XL':
      return 10;
  }
}

export interface MeterColors {
  readonly track: string;
  readonly fill: string;
}

/** The fill in the variant's visual colour (Spectrum's 800 step, 900 in dark), on a gray-300 track. */
export function meterColors(c: ColorPalette, variant: MeterVariant): MeterColors {
  const fill = {
    informative: c.informativeVisual,
    positive: c.positiveVisual,
    notice: c.noticeVisual,
    negative: c.negativeVisual,
  }[variant];
  return { track: c.gray[300], fill };
}

export interface MeterAccessibilityInput {
  readonly label: string;
  readonly value: number;
  readonly minValue: number;
  readonly maxValue: number;
  readonly valueText: string;
}

/**
 * One element for screen readers, named by the label, with the range and the value in words.
 * React Native has no meter role, so it's a progress bar, as the closest one VoiceOver and
 * TalkBack know.
 */
export function meterAccessibility({ label, value, minValue, maxValue, valueText }: MeterAccessibilityInput) {
  const now = Math.min(maxValue, Math.max(minValue, value));
  return {
    accessible: true,
    accessibilityRole: 'progressbar' as const,
    accessibilityLabel: label,
    accessibilityValue: { min: minValue, max: maxValue, now, text: valueText },
  };
}
