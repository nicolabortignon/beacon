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
  type TypeStyle,
  type TypeStyleName,
  type TypeWeight,
} from '@beacon/tokens';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { Platform, useColorScheme, type TextStyle } from 'react-native';

/**
 * Registered font family names per weight, for the font files that loaded (one static file per
 * weight, e.g. `{ 700: 'Switzer-Bold' }`). Weights without a family use the system font.
 */
export interface FontFamilies {
  readonly sans?: Partial<Record<TypeWeight, string>>;
  readonly mono?: Partial<Record<TypeWeight, string>>;
}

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
  /** React Native text style for a ramp style, optionally at another weight (e.g. `ui` at 700 for buttons). */
  textStyle(name: TypeStyleName, weight?: TypeWeight): TextStyle;
}

export const MIN_TOUCH_TARGET: number = Platform.select({ android: 48, default: 44 });

const SYSTEM_MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });

/** Font family and weight for a style: the registered static font if loaded, else the system font. */
export function fontStyle(style: TypeStyle, fonts: FontFamilies, weight: TypeWeight = style.fontWeight): TextStyle {
  const family = fonts[style.font]?.[weight];
  if (family !== undefined) {
    // The file already has the right weight; also setting fontWeight can make Android fake bold.
    return { fontFamily: family };
  }
  return {
    fontFamily: style.font === 'mono' ? SYSTEM_MONO : undefined,
    fontWeight: String(weight) as NonNullable<TextStyle['fontWeight']>,
  };
}

export function createTheme(colorScheme: ColorScheme, fonts: FontFamilies = {}): Theme {
  const type = typeRamp.mobile;
  return {
    colorScheme,
    colors: colors[colorScheme],
    spacing,
    cornerRadius,
    borderWidth,
    focusRing,
    controlHeight: baseHeight.mobile,
    minTouchTarget: MIN_TOUCH_TARGET,
    type,
    fonts,
    textStyle(name, weight) {
      const style = type[name];
      return {
        ...fontStyle(style, fonts, weight),
        fontSize: style.fontSize,
        lineHeight: style.lineHeight,
        letterSpacing: style.letterSpacing,
      };
    },
  };
}

const ThemeContext = createContext<Theme>(createTheme('light'));

export interface ThemeProviderProps {
  children: ReactNode;
  /** Forces a colour scheme; by default the theme follows the system setting. */
  colorScheme?: ColorScheme;
  /** Fonts that loaded; keep the object stable (memoised) between renders. */
  fonts?: FontFamilies;
}

export function ThemeProvider({ children, colorScheme, fonts }: ThemeProviderProps) {
  const system = useColorScheme();
  const scheme: ColorScheme = colorScheme ?? (system === 'dark' ? 'dark' : 'light');
  const theme = useMemo(() => createTheme(scheme, fonts), [scheme, fonts]);
  return <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>;
}

export function useTheme(): Theme {
  return useContext(ThemeContext);
}
