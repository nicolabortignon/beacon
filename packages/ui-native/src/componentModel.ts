// Pure logic for Avatar, Badge, InlineAlert and ListItem (no React Native runtime imports, so it can
// be unit-tested in Node).

import { initialsColors, initialsHueFor, type ColorPalette, type ColorScheme, type InitialsColor } from '@beacon/tokens';
import type { ReactNode } from 'react';
import type { GlyphName } from './Glyph';

/**
 * An icon for a kit slot (an action sheet row, a picker option), drawn in the colour and at the size
 * the slot asks for, as S2's icon slots take `currentColor` and the line height: neutral, negative,
 * or disabled, and greyed with the row. Returns the app's icon or a kit glyph, e.g.
 * `({ color, size }) => <Icon name="globe" color={color} size={size} />`. Icons are decorative: the
 * label names the row.
 */
export type IconRenderer = (props: { readonly color: string; readonly size: number }) => ReactNode;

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

type CodePointRanges = readonly (readonly [number, number])[];

// Letters in Latin script, as code-point ranges rather than a Unicode property escape for the Latin
// script: the kit doesn't rely on property escapes, whose support depends on the JavaScript engine
// (Hermes, in the app). A test keeps them out of this file.
const LATIN_LETTERS: CodePointRanges = [
  [0x0041, 0x005a], // Basic Latin
  [0x0061, 0x007a],
  [0x00c0, 0x00d6], // Latin-1 Supplement, without × and ÷
  [0x00d8, 0x00f6],
  [0x00f8, 0x00ff],
  [0x0100, 0x024f], // Latin Extended-A and -B
  [0x0250, 0x02af], // IPA Extensions: ɓ, ɗ, ɛ and ɔ, in Hausa, Ewe and Akan names
  [0x1e00, 0x1eff], // Latin Extended Additional: Vietnamese
  [0x2c60, 0x2c7f], // Latin Extended-C
  [0xa720, 0xa7ff], // Latin Extended-D
  [0xab30, 0xab6f], // Latin Extended-E
  [0xff21, 0xff3a], // Fullwidth Latin
  [0xff41, 0xff5a],
];

// What isn't a letter, so the search for a word's first letter goes past it: ASCII and Latin-1
// punctuation, digits and symbols, combining marks, general punctuation, symbols and arrows, CJK
// brackets, variation selectors, emoji and flag tags. Anything else is taken for a letter of another
// script, and skips the word.
const NON_LETTERS: CodePointRanges = [
  [0x0000, 0x0040],
  [0x005b, 0x0060],
  [0x007b, 0x00bf],
  [0x00d7, 0x00d7],
  [0x00f7, 0x00f7],
  [0x0300, 0x036f],
  [0x2000, 0x2bff],
  [0x3000, 0x3004],
  [0x3008, 0x3020],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0x1f000, 0x1fbff],
  [0xe0000, 0xe007f],
];

function inRanges(codePoint: number, ranges: CodePointRanges): boolean {
  return ranges.some(([from, to]) => codePoint >= from && codePoint <= to);
}

/** A word's first letter if it's Latin; undefined if it's from another script, or there's none. */
function latinInitial(word: string): string | undefined {
  // for…of walks code points, so letters outside the BMP (and emoji) stay whole.
  for (const char of word) {
    const codePoint = char.codePointAt(0) ?? 0;
    if (inRanges(codePoint, LATIN_LETTERS)) return char;
    if (!inRanges(codePoint, NON_LETTERS)) return undefined;
  }
  return undefined;
}

/**
 * A person's initials, by the web's `initialsOf` rule: up to two, from the first letters of the
 * first and last words ("Ada Lovelace" → "AL"). Spectrum shows initials only for names in Latin
 * script, accented letters included: a word whose first letter is from another script (Chinese,
 * Greek, Cyrillic…), or that has no letters (emoji), is skipped. Null when no word is left, and the
 * avatar shows a generic person instead.
 */
export function personInitials(name: string): string | null {
  const letters = name
    .normalize('NFC')
    .split(/\s+/)
    .map(latinInitial)
    .filter((letter): letter is string => letter !== undefined);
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
 * Avatars smaller than this show one initial: two letters at Switzer's 14px minimum overflow a
 * circle below about 28px, and AvatarGroup's sizes go down to 16, as S2's do.
 */
export const TWO_INITIALS_MIN_SIZE = 28;

/** The initials an avatar `size` across shows: both, or only the first below `TWO_INITIALS_MIN_SIZE`. */
export function initialsForSize(letters: string, size: number): string {
  if (size >= TWO_INITIALS_MIN_SIZE) return letters;
  // Array.from splits by code point, so a letter outside the BMP stays whole.
  return Array.from(letters)[0] ?? letters;
}

/**
 * What a person's avatar `size` across shows: their initials (`personInitials`), only the first below
 * `TWO_INITIALS_MIN_SIZE` (`initialsForSize`). Null for a name without Latin letters, at every size,
 * and the avatar shows the generic person instead.
 */
export function avatarInitials(name: string, size: number): string | null {
  const letters = personInitials(name);
  return letters === null ? null : initialsForSize(letters, size);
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

export interface ListItemAccessibility {
  readonly role: 'button' | 'checkbox' | undefined;
  readonly state: { readonly checked?: boolean; readonly disabled?: boolean } | undefined;
}

/**
 * How a list row presents itself to screen readers: a checkbox with its state when it's selectable
 * (Spectrum's list view with multiple selection), a button when pressing it opens something, and
 * neither when it only shows information.
 */
export function listItemAccessibility({ selected, disabled = false, pressable }: { selected?: boolean; disabled?: boolean; pressable: boolean }): ListItemAccessibility {
  if (selected !== undefined) return { role: 'checkbox', state: { checked: selected, disabled } };
  if (pressable) return { role: 'button', state: disabled ? { disabled } : undefined };
  return { role: undefined, state: undefined };
}
