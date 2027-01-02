// Small outline glyphs used inside the kit's components, drawn on a 20px grid with a 1.5px stroke
// and round caps, matching the app's icons. Decorative: hidden from screen readers.

import type { ColorValue } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

export type GlyphName = 'chevronRight' | 'search' | 'clear' | 'alert' | 'notice' | 'info' | 'checkCircle' | 'check' | 'send' | 'person' | 'asterisk';

export interface GlyphProps {
  name: GlyphName;
  color: ColorValue;
  size?: number;
}

export function Glyph({ name, color, size = 20 }: GlyphProps) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke={color}
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {name === 'chevronRight' && <Path d="m7.75 4.75 5.25 5.25-5.25 5.25" />}
      {name === 'search' && (
        <>
          <Circle cx={8.75} cy={8.75} r={5.25} />
          <Path d="m12.75 12.75 3.75 3.75" />
        </>
      )}
      {name === 'clear' && <Path d="m6 6 8 8M14 6l-8 8" />}
      {name === 'alert' && (
        <>
          <Path d="M8.7 3.95a1.5 1.5 0 0 1 2.6 0l5.9 10.3a1.5 1.5 0 0 1-1.3 2.25H4.1a1.5 1.5 0 0 1-1.3-2.25Z" />
          <Path d="M10 8v3.5" />
          <Circle cx={10} cy={13.9} r={0.6} fill={color} />
        </>
      )}
      {/* S2's notice icon (AlertDiamond): a diamond, so notice and negative differ by more than colour. */}
      {name === 'notice' && (
        <>
          <Path d="M8.94 2.81a1.5 1.5 0 0 1 2.12 0l6.13 6.13a1.5 1.5 0 0 1 0 2.12l-6.13 6.13a1.5 1.5 0 0 1-2.12 0l-6.13-6.13a1.5 1.5 0 0 1 0-2.12Z" />
          <Path d="M10 6.75v3.75" />
          <Circle cx={10} cy={13.1} r={0.6} fill={color} />
        </>
      )}
      {name === 'info' && (
        <>
          <Circle cx={10} cy={10} r={7.25} />
          <Path d="M10 9.25v4.5" />
          <Circle cx={10} cy={6.6} r={0.6} fill={color} />
        </>
      )}
      {name === 'checkCircle' && (
        <>
          <Circle cx={10} cy={10} r={7.25} />
          <Path d="m6.75 10.25 2.25 2.25 4.25-4.75" />
        </>
      )}
      {name === 'check' && <Path d="m5 10.5 3.25 3.25 6.75-7.5" />}
      {/* An arrow pointing up, as the app's send icon. */}
      {name === 'send' && <Path d="M10 16.25V3.75M4.75 9 10 3.75 15.25 9" />}
      {name === 'person' && (
        <>
          <Circle cx={10} cy={6.25} r={4} />
          <Path d="M3.25 18c.3-2.9 3.2-5 6.75-5s6.45 2.1 6.75 5" />
        </>
      )}
      {/* S2's necessity indicator (the `Asterisk` UI icon) after a required field's label. */}
      {name === 'asterisk' && <Path d="M10 4.5v11M5.24 7.25l9.52 5.5M5.24 12.75l9.52-5.5" />}
    </Svg>
  );
}
