// Pure font resolution (no React Native runtime imports, so it can be unit-tested in Node).

import type { TypeStyle, TypeWeight } from '@beacon/tokens';
import type { TextStyle } from 'react-native';

/**
 * Registered font family names per weight, for the font files that loaded (one static file per
 * weight, e.g. `{ 700: 'Switzer-Bold' }`). Weights without a family use the system font.
 */
export interface FontFamilies {
  readonly sans?: Partial<Record<TypeWeight, string>>;
  readonly mono?: Partial<Record<TypeWeight, string>>;
}

export type FontStyle = Pick<TextStyle, 'fontFamily' | 'fontWeight'>;

/**
 * Font family and weight for a ramp style: the registered static font when it's loaded, otherwise
 * the system font (`systemMono` for Geist Mono roles) with a numeric weight.
 */
export function fontStyle(
  style: TypeStyle,
  fonts: FontFamilies,
  systemMono: string,
  weight: TypeWeight = style.fontWeight,
): FontStyle {
  const family = fonts[style.font]?.[weight];
  if (family !== undefined) {
    // The file already has the right weight; also setting fontWeight can make Android fake bold.
    return { fontFamily: family };
  }
  return {
    fontFamily: style.font === 'mono' ? systemMono : undefined,
    fontWeight: String(weight) as NonNullable<TextStyle['fontWeight']>,
  };
}
