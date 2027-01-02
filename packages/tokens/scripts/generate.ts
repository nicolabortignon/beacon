// Builds the typed Spectrum token module (src/generated/spectrum.ts) from @adobe/spectrum-tokens.
// Runs under Node's built-in TypeScript type stripping, so keep to erasable syntax and explicit
// `.ts` import extensions.

import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  mergeTokenFiles,
  parseDimension,
  parseFontWeight,
  resolveInvariant,
  resolveToken,
  type ColorScheme,
  type ResolveContext,
  type Scale,
  type TokenDictionary,
  type TokenValue,
} from '../src/resolve.ts';

export const GENERATED_FILE = fileURLToPath(new URL('../src/generated/spectrum.ts', import.meta.url));

// Semantic colour roles exposed to Beacon code, mapped to Spectrum tokens. Where Spectrum has no
// content-colour token for a family (informative, notice, positive), Beacon uses step 900 of the
// semantic ramp, the text-safe step (about 4.8:1 on white).
export const COLOR_ROLES = {
  backgroundBase: 'background-base-color',
  backgroundLayer1: 'background-layer-1-color',
  backgroundLayer2: 'background-layer-2-color',
  backgroundElevated: 'background-elevated-color',

  headingText: 'heading-color',
  titleText: 'title-color',
  bodyText: 'body-color',
  detailText: 'detail-color',
  codeText: 'code-color',

  neutralBackground: 'neutral-background-color-default',
  neutralBackgroundDown: 'neutral-background-color-down',
  neutralBackgroundSelected: 'neutral-background-color-selected-default',
  neutralSubduedBackground: 'neutral-subdued-background-color-default',
  neutralSubtleBackground: 'neutral-subtle-background-color-default',
  neutralContent: 'neutral-content-color-default',
  neutralContentDown: 'neutral-content-color-down',
  neutralSubduedContent: 'neutral-subdued-content-color-default',
  neutralVisual: 'neutral-visual-color',

  accentBackground: 'accent-background-color-default',
  accentBackgroundDown: 'accent-background-color-down',
  accentSubtleBackground: 'accent-subtle-background-color-default',
  accentContent: 'accent-content-color-default',
  accentContentDown: 'accent-content-color-down',
  accentVisual: 'accent-visual-color',

  informativeBackground: 'informative-background-color-default',
  informativeBackgroundDown: 'informative-background-color-down',
  informativeSubtleBackground: 'informative-subtle-background-color-default',
  informativeContent: 'informative-color-900',
  informativeVisual: 'informative-visual-color',

  negativeBackground: 'negative-background-color-default',
  negativeBackgroundDown: 'negative-background-color-down',
  negativeSubtleBackground: 'negative-subtle-background-color-default',
  negativeContent: 'negative-content-color-default',
  negativeContentDown: 'negative-content-color-down',
  negativeBorder: 'negative-border-color-default',
  negativeBorderFocus: 'negative-border-color-focus',
  negativeVisual: 'negative-visual-color',

  noticeBackground: 'notice-background-color-default',
  noticeSubtleBackground: 'notice-subtle-background-color-default',
  noticeContent: 'notice-color-900',
  noticeVisual: 'notice-visual-color',

  positiveBackground: 'positive-background-color-default',
  positiveBackgroundDown: 'positive-background-color-down',
  positiveSubtleBackground: 'positive-subtle-background-color-default',
  positiveContent: 'positive-color-900',
  positiveVisual: 'positive-visual-color',

  // Spectrum has no semantic neutral border token; its fields and outline controls use gray-300
  // by default and gray-800 for active, high-contrast borders.
  border: 'gray-300',
  borderStrong: 'gray-800',

  disabledBackground: 'disabled-background-color',
  disabledBorder: 'disabled-border-color',
  disabledContent: 'disabled-content-color',
  focusIndicator: 'focus-indicator-color',

  staticWhite: 'transparent-static-white-1000',
  staticBlack: 'transparent-static-black-1000',

  // Spectrum 2's ProgressCircle arc is blue-900 in both schemes, a step darker in dark than the
  // accent background (blue-800 there).
  progressCircleFill: 'accent-color-900',

  // Spectrum 2's transparent overlays, for controls with a static colour: over a photo or a coloured
  // surface such as a toast. S2 uses step 100 for pressed fills, 300 for tracks and outlines, 400 for
  // pressed outlines and 900 for progress fills.
  transparentWhite100: 'transparent-static-white-100',
  transparentWhite300: 'transparent-static-white-300',
  transparentWhite400: 'transparent-static-white-400',
  transparentWhite900: 'transparent-static-white-900',
  transparentBlack100: 'transparent-static-black-100',
  transparentBlack300: 'transparent-static-black-300',
  transparentBlack400: 'transparent-static-black-400',
  transparentBlack900: 'transparent-static-black-900',
} as const satisfies Record<string, string>;

const GRAY_STEPS = [25, 50, 75, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000] as const;

// The Spectrum 2 hues that people's initials are set on, in colour-wheel order, without the grays
// (which would read as "no colour"). The order is part of how a person's ID picks their hue
// (src/initials.ts), so only ever add hues at the end: reordering would change everyone's colour.
export const INITIALS_HUES = [
  'red',
  'orange',
  'yellow',
  'chartreuse',
  'celery',
  'green',
  'seafoam',
  'turquoise',
  'cyan',
  'blue',
  'indigo',
  'purple',
  'fuchsia',
  'magenta',
  'pink',
  'cinnamon',
  'brown',
] as const;
// Initials at step 1100 on a step 300 background: about 6:1 on every hue in both schemes, as
// Spectrum's hue scales are perceptually even (WCAG AA asks 4.5:1). Both steps flip in dark mode.
const INITIALS_BACKGROUND_STEP = 300;
const INITIALS_CONTENT_STEP = 1100;

const CORNER_RADII = {
  none: 'corner-radius-none',
  small: 'corner-radius-small-default',
  medium: 'corner-radius-medium-default',
  large: 'corner-radius-large-default',
  extraLarge: 'corner-radius-extra-large-default',
} as const;

const FONT_WEIGHTS = {
  light: 'light-font-weight',
  regular: 'regular-font-weight',
  medium: 'medium-font-weight',
  bold: 'bold-font-weight',
  extraBold: 'extra-bold-font-weight',
  black: 'black-font-weight',
} as const;

const SHADOWS = {
  emphasized: 'drop-shadow-emphasized',
  emphasizedHover: 'drop-shadow-emphasized-hover',
  elevated: 'drop-shadow-elevated',
  dragged: 'drop-shadow-dragged',
} as const;

export interface SpectrumSource {
  version: string;
  tokens: TokenDictionary;
}

export interface ShadowLayer {
  x: number;
  y: number;
  blur: number;
  spread: number;
  color: string;
}

type NumberScale = Record<string, number>;

export interface SpectrumModel {
  version: string;
  colors: Record<ColorScheme, Record<string, string | Record<string, string>>>;
  initialsColors: Record<ColorScheme, Record<string, { background: string; content: string }>>;
  spacing: NumberScale;
  cornerRadius: NumberScale;
  borderWidth: NumberScale;
  focusRing: { thickness: number; gap: number };
  baseHeight: Record<Scale, NumberScale>;
  controlSize: Record<Scale, NumberScale>;
  switchControlWidth: Record<Scale, NumberScale>;
  radioSelectionIndicator: number;
  opacity: { disabled: number };
  fontSize: Record<Scale, NumberScale>;
  lineHeight: Record<Scale, NumberScale>;
  lineHeightMultiplier: NumberScale;
  fontWeight: NumberScale;
  shadows: Record<ColorScheme, Record<string, ShadowLayer[]>>;
}

/** Reads every `src/*.json` file of the installed @adobe/spectrum-tokens package. */
export function loadSpectrumTokens(): SpectrumSource {
  const require = createRequire(import.meta.url);
  // Only `./src/*` is exported by the package, so resolve a known source file and walk from it.
  const srcDir = dirname(require.resolve('@adobe/spectrum-tokens/src/layout.json'));
  const pkg = JSON.parse(readFileSync(join(srcDir, '..', 'package.json'), 'utf8')) as { version: string };
  const files = readdirSync(srcDir)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .map((file) => JSON.parse(readFileSync(join(srcDir, file), 'utf8')) as TokenDictionary);
  return { version: pkg.version, tokens: mergeTokenFiles(files) };
}

/** Resolves the token subset Beacon uses into plain numbers and colour strings. */
export function buildSpectrumModel({ version, tokens }: SpectrumSource): SpectrumModel {
  const at = (name: string, context: ResolveContext): TokenValue => resolveToken(tokens, name, context);
  const color = (name: string, colorScheme: ColorScheme): string => asColor(at(name, { colorScheme, scale: 'desktop' }), name);
  const dimension = (name: string, scale: Scale): number => parseDimension(at(name, { colorScheme: 'light', scale }));
  // Values emitted once (not per scale or scheme) must really be the same everywhere.
  const invariant = (name: string): TokenValue => resolveInvariant(tokens, name);
  const invariantDimension = (name: string): number => parseDimension(invariant(name));

  return {
    version,
    colors: perScheme((scheme) => ({
      ...mapValues(COLOR_ROLES, (name) => color(name, scheme)),
      gray: Object.fromEntries(GRAY_STEPS.map((step) => [step, color(`gray-${step}`, scheme)])),
    })),
    initialsColors: perScheme((scheme) =>
      Object.fromEntries(
        INITIALS_HUES.map((hue) => [
          hue,
          {
            background: color(`${hue}-${INITIALS_BACKGROUND_STEP}`, scheme),
            content: color(`${hue}-${INITIALS_CONTENT_STEP}`, scheme),
          },
        ]),
      ),
    ),
    spacing: numberedScale(tokens, /^spacing-(\d+)$/, invariantDimension),
    cornerRadius: mapValues(CORNER_RADII, invariantDimension),
    borderWidth: numberedScale(tokens, /^border-width-(\d+)$/, invariantDimension),
    focusRing: { thickness: invariantDimension('focus-indicator-thickness'), gap: invariantDimension('focus-ring-gap') },
    baseHeight: perScale((scale) =>
      namedScale(tokens, /^base-height-(.+)$/, (name) => dimension(name, scale)),
    ),
    // Checkbox and radio button sizes. Spectrum deprecated checkbox-control-size-* and
    // radio-button-control-size-* ("consolidated into the shared control-size-* scale"), and React
    // Spectrum S2 sizes both controls from this scale, so it's the one to use.
    controlSize: perScale((scale) =>
      namedScale(tokens, /^control-size-(.+)$/, (name) => dimension(name, scale)),
    ),
    // A switch's track is as tall as the control size above and this wide.
    switchControlWidth: perScale((scale) =>
      namedScale(tokens, /^switch-control-width-(.+)$/, (name) => dimension(name, scale)),
    ),
    // The dot a selected radio button keeps inside its filled ring.
    radioSelectionIndicator: invariantDimension('radio-button-selection-indicator'),
    opacity: { disabled: asOpacity(invariant('opacity-disabled'), 'opacity-disabled') },
    fontSize: perScale((scale) =>
      numberedScale(tokens, /^font-size-(\d+)$/, (name) => dimension(name, scale)),
    ),
    lineHeight: perScale((scale) =>
      numberedScale(tokens, /^line-height-font-size-(\d+)$/, (name) => dimension(name, scale)),
    ),
    lineHeightMultiplier: numberedScale(tokens, /^line-height-(\d+)$/, (name) => asNumber(invariant(name), name)),
    fontWeight: mapValues(FONT_WEIGHTS, (name) => parseFontWeight(invariant(name))),
    shadows: perScheme((colorScheme) =>
      mapValues(SHADOWS, (name) => asShadow(at(name, { colorScheme, scale: 'desktop' }), name)),
    ),
  };
}

function perScheme<T>(build: (colorScheme: ColorScheme) => T): Record<ColorScheme, T> {
  return { light: build('light'), dark: build('dark') };
}

function perScale<T>(build: (scale: Scale) => T): Record<Scale, T> {
  return { desktop: build('desktop'), mobile: build('mobile') };
}

function mapValues<K extends string, V>(record: Record<K, string>, map: (name: string) => V): Record<K, V> {
  return Object.fromEntries(Object.entries<string>(record).map(([key, name]) => [key, map(name)])) as Record<K, V>;
}

function activeTokenNames(tokens: TokenDictionary, pattern: RegExp): [string, string][] {
  return Object.keys(tokens)
    .filter((name) => tokens[name]?.['deprecated'] !== true)
    .flatMap((name) => {
      const key = pattern.exec(name)?.[1];
      return key === undefined ? [] : [[key, name] as [string, string]];
    });
}

/** `spacing-100` style tokens, keyed by their numeric step (JS orders integer keys ascending). */
function numberedScale(tokens: TokenDictionary, pattern: RegExp, read: (name: string) => number): NumberScale {
  return Object.fromEntries(activeTokenNames(tokens, pattern).map(([step, name]) => [Number(step), read(name)]));
}

/** `base-height-extra-small` style tokens, keyed by camelCased suffix, ordered by value. */
function namedScale(tokens: TokenDictionary, pattern: RegExp, read: (name: string) => number): NumberScale {
  const entries = activeTokenNames(tokens, pattern).map(([key, name]) => [camelCase(key), read(name)] as const);
  return Object.fromEntries(entries.sort((a, b) => a[1] - b[1]));
}

function camelCase(value: string): string {
  return value.replace(/-([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());
}

/** Opacity tokens are numbers written as strings ("0.3"). */
function asOpacity(value: TokenValue, name: string): number {
  const opacity = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
  if (Number.isFinite(opacity) && opacity >= 0 && opacity <= 1) return opacity;
  throw new Error(`Token "${name}" should be an opacity from 0 to 1, got ${JSON.stringify(value)}`);
}

function asNumber(value: TokenValue, name: string): number {
  if (typeof value === 'number') return value;
  throw new Error(`Token "${name}" should be a number, got ${JSON.stringify(value)}`);
}

function asColor(value: TokenValue, name: string): string {
  if (typeof value === 'string' && /^(rgba?\(|#)/.test(value)) return value;
  throw new Error(`Token "${name}" should be a colour, got ${JSON.stringify(value)}`);
}

function asShadow(value: TokenValue, name: string): ShadowLayer[] {
  if (!Array.isArray(value)) throw new Error(`Token "${name}" should be a list of shadow layers`);
  return value.map((layer) => {
    if (layer === null || typeof layer !== 'object' || Array.isArray(layer)) {
      throw new Error(`Token "${name}" has a malformed shadow layer`);
    }
    return {
      x: parseDimension(layer['x'] ?? null),
      y: parseDimension(layer['y'] ?? null),
      blur: parseDimension(layer['blur'] ?? null),
      spread: parseDimension(layer['spread'] ?? null),
      color: asColor(layer['color'] ?? null, name),
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Rendering

/** Renders the model as a TypeScript module. */
export function renderSpectrumModule(model: SpectrumModel): string {
  const roleNames = Object.keys(COLOR_ROLES);
  const constant = (name: string, value: unknown, type?: string): string =>
    `export const ${name}${type === undefined ? '' : `: ${type}`} = ${literal(value, 0)}${type === undefined ? ' as const' : ''};`;

  return [
    `// Generated by packages/tokens/scripts/build.mjs from @adobe/spectrum-tokens ${model.version}.`,
    '// Do not edit by hand. To regenerate: npm run build -w @beacon/tokens',
    '// Token values: Copyright Adobe, Apache License 2.0 (https://github.com/adobe/spectrum-design-data).',
    '',
    `export const spectrumTokensVersion = '${model.version}';`,
    '',
    `export type GrayStep = ${GRAY_STEPS.join(' | ')};`,
    '',
    '/** Semantic colours for one colour scheme, resolved from Spectrum tokens. */',
    'export interface ColorPalette {',
    ...roleNames.map((role) => `  readonly ${role}: string;`),
    '  readonly gray: Readonly<Record<GrayStep, string>>;',
    '}',
    '',
    '/** One layer of a drop shadow, in pixels. */',
    'export interface ShadowLayer {',
    '  readonly x: number;',
    '  readonly y: number;',
    '  readonly blur: number;',
    '  readonly spread: number;',
    '  readonly color: string;',
    '}',
    '',
    `export type ShadowName = ${Object.keys(SHADOWS).map((name) => `'${name}'`).join(' | ')};`,
    '',
    constant('colors', model.colors, "Readonly<Record<'light' | 'dark', ColorPalette>>"),
    '',
    '/** A Spectrum 2 hue that initials are set on. */',
    `export type InitialsHue = ${INITIALS_HUES.map((hue) => `'${hue}'`).join(' | ')};`,
    '',
    '/** The hues for initials, in the order a person\'s ID picks from. Only ever append. */',
    constant('initialsHues', INITIALS_HUES, 'readonly InitialsHue[]'),
    '',
    '/** Initials (`content`) on their circle (`background`), one hue in one colour scheme. */',
    'export interface InitialsColor {',
    '  readonly background: string;',
    '  readonly content: string;',
    '}',
    '',
    constant(
      'initialsColors',
      model.initialsColors,
      "Readonly<Record<'light' | 'dark', Readonly<Record<InitialsHue, InitialsColor>>>>",
    ),
    '',
    constant('spacing', model.spacing),
    '',
    constant('cornerRadius', model.cornerRadius),
    '',
    constant('borderWidth', model.borderWidth),
    '',
    constant('focusRing', model.focusRing),
    '',
    constant('baseHeight', model.baseHeight),
    '',
    constant('controlSize', model.controlSize),
    '',
    constant('switchControlWidth', model.switchControlWidth),
    '',
    constant('radioSelectionIndicator', model.radioSelectionIndicator),
    '',
    constant('opacity', model.opacity),
    '',
    constant('fontSize', model.fontSize),
    '',
    constant('lineHeight', model.lineHeight),
    '',
    constant('lineHeightMultiplier', model.lineHeightMultiplier),
    '',
    constant('fontWeight', model.fontWeight),
    '',
    constant(
      'shadows',
      model.shadows,
      "Readonly<Record<'light' | 'dark', Readonly<Record<ShadowName, readonly ShadowLayer[]>>>>",
    ),
    '',
  ].join('\n');
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const INTEGER_KEY = /^(0|[1-9]\d*)$/;

function literal(value: unknown, depth: number): string {
  const indent = '  '.repeat(depth + 1);
  const closing = '  '.repeat(depth);
  if (typeof value === 'string') return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    return `[\n${value.map((item) => `${indent}${literal(item, depth + 1)},`).join('\n')}\n${closing}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).map(([key, item]) => {
      const name = IDENTIFIER.test(key) || INTEGER_KEY.test(key) ? key : `'${key}'`;
      return `${name}: ${literal(item, depth + 1)}`;
    });
    if (entries.length === 0) return '{}';
    // Small records of plain values (shadow layers) read best on one line.
    const flat = Object.values(value).every((item) => typeof item !== 'object');
    if (flat && depth > 1 && entries.length <= 5) return `{ ${entries.join(', ')} }`;
    return `{\n${entries.map((entry) => `${indent}${entry},`).join('\n')}\n${closing}}`;
  }
  throw new Error(`Cannot render ${JSON.stringify(value)}`);
}
