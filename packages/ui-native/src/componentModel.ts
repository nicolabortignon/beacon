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

/** Up to two initials: the first letters of the first and last words ("Ada Lovelace" → "AL"). */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter((word) => word !== '');
  const first = words[0];
  if (first === undefined) return '?';
  const last = words.length > 1 ? words[words.length - 1] : undefined;
  // Array.from splits by code point, so letters outside the BMP (and emoji) stay whole.
  return `${Array.from(first)[0] ?? ''}${last !== undefined ? (Array.from(last)[0] ?? '') : ''}`.toLocaleUpperCase();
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
 * The colours of a person's avatar: their Spectrum hue, picked from their account ID exactly as the
 * web's `Initials` does, so they look the same everywhere (initials at step 1100 on step 300, at
 * least 4.5:1 in both themes; tested in @beacon/tokens). Grey without an ID.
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
