// Beacon's type ramp: Spectrum 2 roles set in Switzer (14px and up) and Geist Mono (11–12px).
// See docs/research/spectrum-foundations.md §3.9.
//
// - Switzer roles follow Spectrum's desktop (medium) and mobile (large, about ×1.25) tokens.
// - Metadata, helper text, values and code are Geist Mono at fixed sizes (12px, 11px) on every
//   platform, so a role keeps its typeface across devices. 13px and anything below 11px are never used.
// - Weights follow Spectrum 2: ExtraBold headings, Bold titles, Regular body, Medium detail.
// - Letter spacing is 0 throughout.

import { fontSize, fontWeight, lineHeight, lineHeightMultiplier } from './generated/spectrum';

export type TypeScale = 'desktop' | 'mobile';
export type FontRole = 'sans' | 'mono';
/** The weights the type ramp and components use; native apps bundle one font file per weight. */
export const TYPE_WEIGHTS = [400, 500, 700, 800] as const;
export type TypeWeight = (typeof TYPE_WEIGHTS)[number];
type FontSizeStep = keyof typeof fontSize.desktop;

export interface TypeStyle {
  readonly font: FontRole;
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly fontWeight: TypeWeight;
  readonly letterSpacing: number;
}

export type TypeStyleName =
  | 'heading2xl'
  | 'headingXl'
  | 'headingLg'
  | 'heading'
  | 'headingSm'
  | 'headingXs'
  | 'titleXl'
  | 'titleLg'
  | 'title'
  | 'titleSm'
  | 'bodyLg'
  | 'body'
  | 'bodySm'
  | 'uiLg'
  | 'ui'
  | 'detail'
  | 'meta'
  | 'metaStrong'
  | 'metaSmall'
  | 'code';

export type TypeRamp = Readonly<Record<TypeStyleName, TypeStyle>>;

/** Typeface names. Native apps register one font file per weight; see the mobile app's font loader. */
export const fontFamilies = { sans: 'Switzer', mono: 'Geist Mono' } as const;

/** The size rules every style obeys (tested). */
export const typeRules = { sansMinimum: 14, monoMaximum: 12, minimum: 11 } as const;

function sans(scale: TypeScale, step: FontSizeStep, weight: TypeWeight, leading: 'tight' | 'body'): TypeStyle {
  const size = fontSize[scale][step];
  return {
    font: 'sans',
    fontSize: size,
    // Headings, titles, UI and detail use Spectrum's per-size line heights; body text uses 1.5.
    lineHeight: leading === 'body' ? size * lineHeightMultiplier[200] : lineHeight[scale][step],
    fontWeight: weight,
    letterSpacing: 0,
  };
}

function mono(size: 11 | 12, leading: number, weight: TypeWeight): TypeStyle {
  return { font: 'mono', fontSize: size, lineHeight: leading, fontWeight: weight, letterSpacing: 0 };
}

function rampFor(scale: TypeScale): TypeRamp {
  return {
    // Headings: the broadest idea on a screen (page and section titles).
    heading2xl: sans(scale, 1100, fontWeight.extraBold, 'tight'),
    headingXl: sans(scale, 900, fontWeight.extraBold, 'tight'),
    headingLg: sans(scale, 700, fontWeight.extraBold, 'tight'),
    heading: sans(scale, 500, fontWeight.extraBold, 'tight'),
    headingSm: sans(scale, 400, fontWeight.extraBold, 'tight'),
    headingXs: sans(scale, 300, fontWeight.extraBold, 'tight'),
    // Titles: need-to-know names (people, groups, cards).
    titleXl: sans(scale, 400, fontWeight.bold, 'tight'),
    titleLg: sans(scale, 300, fontWeight.bold, 'tight'),
    title: sans(scale, 200, fontWeight.bold, 'tight'),
    titleSm: sans(scale, 100, fontWeight.bold, 'tight'),
    // Body: multi-line content. On mobile, posts and chat use bodySm (17px, the iOS body size).
    bodyLg: sans(scale, 300, fontWeight.regular, 'body'),
    body: sans(scale, 200, fontWeight.regular, 'body'),
    bodySm: sans(scale, 100, fontWeight.regular, 'body'),
    // UI: text inside controls. Regular for fields; components use 500 for action buttons and
    // tabs, and 700 for buttons.
    uiLg: sans(scale, 200, fontWeight.regular, 'tight'),
    ui: sans(scale, 100, fontWeight.regular, 'tight'),
    detail: sans(scale, 100, fontWeight.medium, 'tight'),
    // Geist Mono roles, fixed on both scales.
    meta: mono(12, 16, fontWeight.regular), // timestamps, counts, helper text, values
    metaStrong: mono(12, 16, fontWeight.medium), // badges, counters, labels next to icons
    metaSmall: mono(11, 14, fontWeight.regular), // dense metadata ("meta-xs" in the foundations doc)
    code: mono(12, 18, fontWeight.regular),
  };
}

export const typeRamp: Readonly<Record<TypeScale, TypeRamp>> = {
  desktop: rampFor('desktop'),
  mobile: rampFor('mobile'),
};
