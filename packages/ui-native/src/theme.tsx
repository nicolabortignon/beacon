import type { ColorScheme } from '@beacon/tokens';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { Platform, useColorScheme } from 'react-native';
import type { FontFamilies } from './fontStyle';
import { buildTheme, type Theme } from './themeModel';

export type { Theme } from './themeModel';

/** Minimum hit area: 44pt on iOS, 48dp on Android. */
export const MIN_TOUCH_TARGET: number = Platform.select({ android: 48, default: 44 });

/** The platform's monospace font, used for Geist Mono roles when Geist Mono isn't bundled. */
export const SYSTEM_MONO: string = Platform.select({ ios: 'Menlo', default: 'monospace' });

export function createTheme(colorScheme: ColorScheme, fonts: FontFamilies = {}): Theme {
  return buildTheme(colorScheme, fonts, { minTouchTarget: MIN_TOUCH_TARGET, systemMono: SYSTEM_MONO });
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
