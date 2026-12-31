// Pure logic for Avatar, Badge, InlineAlert and ListItem (no React Native runtime imports, so it can
// be unit-tested in Node).

import type { ColorPalette } from '@beacon/tokens';

/** Spectrum's semantic variants. `neutral` stays grey, so it never competes with the accent. */
export type StatusVariant = 'neutral' | 'informative' | 'positive' | 'notice' | 'negative';

export interface StatusColors {
  /** Border of an inline alert; the glyph colour. */
  readonly visual: string;
  /** Subtle badge background. */
  readonly subtleBackground: string;
  /** Text on the subtle background. */
  readonly content: string;
}

export function statusColors(c: ColorPalette, variant: StatusVariant): StatusColors {
  switch (variant) {
    case 'neutral':
      return { visual: c.neutralVisual, subtleBackground: c.gray[100], content: c.neutralContent };
    case 'informative':
      return { visual: c.informativeVisual, subtleBackground: c.informativeSubtleBackground, content: c.informativeContent };
    case 'positive':
      return { visual: c.positiveVisual, subtleBackground: c.positiveSubtleBackground, content: c.positiveContent };
    case 'notice':
      return { visual: c.noticeVisual, subtleBackground: c.noticeSubtleBackground, content: c.noticeContent };
    case 'negative':
      return { visual: c.negativeVisual, subtleBackground: c.negativeSubtleBackground, content: c.negativeContent };
  }
}

/** Up to two initials: the first letters of the first and last words ("Ada Lovelace" → "AL"). */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter((word) => word !== '');
  const first = words[0];
  if (first === undefined) return '?';
  const last = words.length > 1 ? words[words.length - 1] : undefined;
  // Array.from splits by code point, so letters outside the BMP (and emoji) stay whole.
  return `${Array.from(first)[0] ?? ''}${last !== undefined ? (Array.from(last)[0] ?? '') : ''}`.toLocaleUpperCase();
}

/** Avatar initials scale with the circle but stay at Switzer's 14px minimum. */
export function avatarFontSize(size: number): number {
  return Math.max(14, Math.round(size * 0.4));
}

/** One accessible name for a row: its visible lines, in reading order. */
export function combinedLabel(parts: readonly (string | null | undefined)[]): string {
  return parts.filter((part): part is string => part !== null && part !== undefined && part.trim() !== '').join(', ');
}
