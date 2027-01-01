// Pure StatusLight logic (no React Native runtime imports, so it can be unit-tested in Node).

import type { ColorPalette } from '@beacon/tokens';
import type { StatusVariant } from './componentModel';

export type StatusLightSize = 'S' | 'M' | 'L' | 'XL';

export interface StatusLightColors {
  /** The dot. */
  readonly light: string;
  readonly label: string;
}

/**
 * The dot in the variant's visual colour, and a neutral label: the words carry the meaning, the
 * colour only reinforces it. A neutral light's label is subdued (gray-600), as in Spectrum 2.
 */
export function statusLightColors(c: ColorPalette, variant: StatusVariant): StatusLightColors {
  switch (variant) {
    case 'neutral':
      return { light: c.neutralVisual, label: c.gray[600] };
    case 'informative':
      return { light: c.informativeVisual, label: c.neutralContent };
    case 'positive':
      return { light: c.positiveVisual, label: c.neutralContent };
    case 'notice':
      return { light: c.noticeVisual, label: c.neutralContent };
    case 'negative':
      return { light: c.negativeVisual, label: c.neutralContent };
  }
}

const DOT_SIZE: Readonly<Record<StatusLightSize, number>> = { S: 8, M: 10, L: 12, XL: 14 };

/** The dot's Spectrum 2 size, and the top margin that centres it on the label's first line. */
export function statusLightDot(size: StatusLightSize, lineHeight: number): { size: number; marginTop: number } {
  const dot = DOT_SIZE[size];
  return { size: dot, marginTop: Math.max(0, (lineHeight - dot) / 2) };
}
