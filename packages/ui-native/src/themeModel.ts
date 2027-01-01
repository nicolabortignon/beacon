// The theme object, built without React Native runtime imports so it can be unit-tested in Node.
// theme.tsx supplies the platform values (touch target, system monospace font).

import {
  TYPE_WEIGHTS,
  baseHeight,
  borderWidth,
  colors,
  controlSize,
  cornerRadius,
  focusRing,
  opacity,
  radioSelectionIndicator,
  shadows,
  spacing,
  typeRamp,
  type ColorPalette,
  type ColorScheme,
  type ShadowLayer,
  type ShadowName,
  type TypeRamp,
  type TypeStyle,
  type TypeStyleName,
  type TypeWeight,
} from '@beacon/tokens';
import type { TextStyle } from 'react-native';
import { fontStyle, type FontFamilies } from './fontStyle';

export interface Theme {
  readonly colorScheme: ColorScheme;
  readonly colors: ColorPalette;
  readonly spacing: typeof spacing;
  readonly cornerRadius: typeof cornerRadius;
  readonly borderWidth: typeof borderWidth;
  readonly focusRing: typeof focusRing;
  /** Spectrum control heights at the large (touch) scale. */
  readonly controlHeight: (typeof baseHeight)['mobile'];
  /** Spectrum's shared control sizes (checkboxes, radio buttons) at the large (touch) scale; `medium` is the default size. */
  readonly controlSize: (typeof controlSize)['mobile'];
  /** The dot a selected radio button keeps. */
  readonly radioSelectionIndicator: number;
  /** Disabled content that isn't text or a control, such as an avatar. */
  readonly opacity: typeof opacity;
  /** Drop shadows for this scheme; see `boxShadow`. */
  readonly shadows: Readonly<Record<ShadowName, readonly ShadowLayer[]>>;
  /** Minimum hit area: 44pt on iOS, 48dp on Android. */
  readonly minTouchTarget: number;
  /** Beacon's type ramp at the mobile (large) scale. */
  readonly type: TypeRamp;
  readonly fonts: FontFamilies;
  /**
   * React Native text style for a ramp style, optionally at another weight (e.g. `ui` at 700 for
   * buttons). Styles are built once per theme, so the same object comes back on every call.
   */
  textStyle(name: TypeStyleName, weight?: TypeWeight): TextStyle;
}

export interface PlatformMetrics {
  readonly minTouchTarget: number;
  readonly systemMono: string;
}

/**
 * The colour scheme to use: the person's chosen theme (Light or Dark, in Options), or the device's
 * when they haven't chosen one (System). Light when the device doesn't say.
 */
export function resolveColorScheme(preference: ColorScheme | undefined, system: string | null | undefined): ColorScheme {
  return preference ?? (system === 'dark' ? 'dark' : 'light');
}

export function buildTheme(colorScheme: ColorScheme, fonts: FontFamilies, platform: PlatformMetrics): Theme {
  const type = typeRamp.mobile;
  const makeStyle = (style: TypeStyle, weight: TypeWeight): TextStyle =>
    Object.freeze({
      ...fontStyle(style, fonts, platform.systemMono, weight),
      fontSize: style.fontSize,
      lineHeight: style.lineHeight,
      letterSpacing: style.letterSpacing,
    });
  // Every ramp style at every weight, built once per theme; textStyle() returns these objects.
  const textStyles = new Map<string, TextStyle>();
  for (const [name, style] of Object.entries(type)) {
    for (const weight of TYPE_WEIGHTS) textStyles.set(`${name}:${weight}`, makeStyle(style, weight));
  }
  return {
    colorScheme,
    colors: colors[colorScheme],
    spacing,
    cornerRadius,
    borderWidth,
    focusRing,
    controlHeight: baseHeight.mobile,
    controlSize: controlSize.mobile,
    radioSelectionIndicator,
    opacity,
    shadows: shadows[colorScheme],
    minTouchTarget: platform.minTouchTarget,
    type,
    fonts,
    textStyle: (name, weight = type[name].fontWeight) => textStyles.get(`${name}:${weight}`) ?? makeStyle(type[name], weight),
  };
}
