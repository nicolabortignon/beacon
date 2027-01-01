// Pure logic for Avatar, Badge, InlineAlert and ListItem (no React Native runtime imports, so it can
// be unit-tested in Node).

import { initialsColors, initialsHueFor, type ColorPalette, type ColorScheme, type InitialsColor } from '@beacon/tokens';
import type { GlyphName } from './Glyph';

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

const STATUS_GLYPHS: Readonly<Record<StatusVariant, GlyphName | null>> = {
  neutral: null,
  informative: 'info',
  positive: 'checkCircle',
  notice: 'notice',
  negative: 'alert',
};

/**
 * The icon an inline alert shows, as in S2's InlineAlert: an info circle, a check circle, a diamond
 * for notice and a triangle for negative, so no two variants differ by colour alone. None for neutral.
 */
export function statusGlyph(variant: StatusVariant): GlyphName | null {
  return STATUS_GLYPHS[variant];
}

/**
 * Up to two initials for a group's tile: the first characters of the first and last words, in any
 * script ("Design Team" → "DT"). People's avatars use `personInitials`, which follows Spectrum's
 * rule for people.
 */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter((word) => word !== '');
  const first = words[0];
  if (first === undefined) return '?';
  const last = words.length > 1 ? words[words.length - 1] : undefined;
  // Array.from splits by code point, so letters outside the BMP (and emoji) stay whole.
  return `${Array.from(first)[0] ?? ''}${last !== undefined ? (Array.from(last)[0] ?? '') : ''}`.toLocaleUpperCase();
}

const FIRST_LETTER = /\p{L}/u;
const LATIN = /\p{Script=Latin}/u;

/**
 * A person's initials, exactly as the web's `initialsOf` picks them: up to two, from the first
 * letters of the first and last words ("Ada Lovelace" → "AL"). Spectrum shows initials only for
 * names in Latin script, accented letters included: a word whose first letter is from another script
 * (Chinese, Greek, Cyrillic…), or that has no letters (emoji), is skipped. Null when no word is
 * left, and the avatar shows a generic person instead.
 */
export function personInitials(name: string): string | null {
  const letters = name
    .normalize('NFC')
    .split(/\s+/)
    .map((word) => FIRST_LETTER.exec(word)?.[0])
    .filter((letter): letter is string => letter !== undefined && LATIN.test(letter));
  const first = letters[0];
  if (first === undefined) return null;
  const last = letters.length > 1 ? letters[letters.length - 1] : '';
  return (first + last).toUpperCase();
}

/** The generic person fills about 60% of the avatar, as the web's does. */
export function avatarGlyphSize(size: number): number {
  return Math.round(size * 0.6);
}

/**
 * The colours of a person's avatar: their Spectrum hue, picked from their account ID exactly as the
 * web's `Initials` does, so they look the same everywhere (initials at step 1100 on step 300, at
 * least 4.5:1 in both themes; tested in @beacon/tokens). Grey without an ID, and for the generic
 * person (pass no ID).
 */
export function avatarColors(colors: ColorPalette, colorScheme: ColorScheme, id: string | undefined): InitialsColor {
  if (id === undefined) return { background: colors.gray[200], content: colors.gray[800] };
  return initialsColors[colorScheme][initialsHueFor(id)];
}

/** Avatar initials scale with the circle but stay at Switzer's 14px minimum. */
export function avatarFontSize(size: number): number {
  return Math.max(14, Math.round(size * 0.4));
}

/** One accessible name for a row: its visible lines, in reading order. */
export function combinedLabel(parts: readonly (string | null | undefined)[]): string {
  return parts.filter((part): part is string => part !== null && part !== undefined && part.trim() !== '').join(', ');
}
