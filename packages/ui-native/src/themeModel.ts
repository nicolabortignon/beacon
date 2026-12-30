// The theme object, built without React Native runtime imports so it can be unit-tested in Node.
// theme.tsx supplies the platform values (touch target, system monospace font).

import {
  baseHeight,
  borderWidth,
  colors,
  cornerRadius,
  focusRing,
  spacing,
  typeRamp,
  type ColorPalette,
  type ColorScheme,
  type TypeRamp,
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

const WEIGHTS: readonly TypeWeight[] = [400, 500, 700, 800];

type TextStyles = Readonly<Record<TypeStyleName, Readonly<Record<TypeWeight, TextStyle>>>>;

function buildTextStyles(type: TypeRamp, fonts: FontFamilies, systemMono: string): TextStyles {
  const styles: Partial<Record<TypeStyleName, Readonly<Record<TypeWeight, TextStyle>>>> = {};
  for (const [name, style] of Object.entries(type) as [TypeStyleName, TypeRamp[TypeStyleName]][]) {
    const byWeight: Partial<Record<TypeWeight, TextStyle>> = {};
    for (const weight of WEIGHTS) {
      byWeight[weight] = Object.freeze({
        ...fontStyle(style, fonts, systemMono, weight),
        fontSize: style.fontSize,
        lineHeight: style.lineHeight,
        letterSpacing: style.letterSpacing,
      });
    }
    styles[name] = byWeight as Record<TypeWeight, TextStyle>;
  }
  return styles as TextStyles;
}

export function buildTheme(colorScheme: ColorScheme, fonts: FontFamilies, platform: PlatformMetrics): Theme {
  const type = typeRamp.mobile;
  const textStyles = buildTextStyles(type, fonts, platform.systemMono);
  return {
    colorScheme,
    colors: colors[colorScheme],
    spacing,
    cornerRadius,
    borderWidth,
    focusRing,
    controlHeight: baseHeight.mobile,
    minTouchTarget: platform.minTouchTarget,
    type,
    fonts,
    textStyle: (name, weight = type[name].fontWeight) => textStyles[name][weight],
  };
}
