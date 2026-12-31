// Placeholder Beacon mark (a light sending signals both ways) until the brand is final. Neutral
// colours from the theme, so it inverts in dark mode like the rest of the interface.

import { useTheme } from '@beacon/ui-native';
import { View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

export function BrandTile({ size = 64 }: { size?: number }) {
  const { colors, cornerRadius } = useTheme();
  const mark = colors.gray[25];
  return (
    <View
      accessibilityRole="image"
      accessibilityLabel="Beacon"
      style={{
        width: size,
        height: size,
        borderRadius: cornerRadius.extraLarge,
        borderCurve: 'continuous',
        backgroundColor: colors.neutralBackground,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Svg width={size * 0.75} height={size * 0.75} viewBox="0 0 48 48" fill="none" stroke={mark} strokeWidth={3} strokeLinecap="round">
        <Circle cx={24} cy={24} r={4} fill={mark} stroke="none" />
        <Path d="M30.36 17.64a9 9 0 0 1 0 12.72M17.64 30.36a9 9 0 0 1 0-12.72" />
        <Path opacity={0.55} d="M34.61 13.39a15 15 0 0 1 0 21.22M13.39 34.61a15 15 0 0 1 0-21.22" />
      </Svg>
    </View>
  );
}
