import { View, type StyleProp, type ViewStyle } from 'react-native';
import type { StatusVariant } from './componentModel';
import { statusLightColors, statusLightDot, type StatusLightSize } from './statusLightModel';
import { Text } from './Text';
import { useTheme } from './theme';

export interface StatusLightProps {
  /** The status in words, in sentence case: "Live", "Ended". It carries the meaning; the colour only reinforces it. */
  children: string;
  /** Neutral (grey) by default. */
  variant?: StatusVariant;
  /** The dot is 8 to 14px; L and XL also use the larger text. Defaults to M. */
  size?: StatusLightSize;
  /**
   * For a status that changes while it's shown: Android's screen readers then announce the new
   * words (iOS has no live regions; announce important changes with AccessibilityInfo there).
   */
  isLive?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * Spectrum 2 style status light: a coloured dot before a short label, for the state of something,
 * such as whether an announcement is live or has ended. Screen readers hear only the words; the
 * dot is decorative.
 */
export function StatusLight({ children, variant = 'neutral', size = 'M', isLive = false, style }: StatusLightProps) {
  const theme = useTheme();
  const colors = statusLightColors(theme.colors, variant);
  const textVariant = size === 'L' || size === 'XL' ? 'uiLg' : 'ui';
  const dot = statusLightDot(size, theme.textStyle(textVariant).lineHeight ?? 0);
  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={children}
      accessibilityLiveRegion={isLive ? 'polite' : 'none'}
      style={[{ flexDirection: 'row', alignItems: 'flex-start', alignSelf: 'flex-start', gap: theme.spacing[100] }, style]}
    >
      <View
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
        style={{ width: dot.size, height: dot.size, marginTop: dot.marginTop, borderRadius: dot.size / 2, backgroundColor: colors.light }}
      />
      <Text variant={textVariant} style={{ flexShrink: 1, color: colors.label }}>
        {children}
      </Text>
    </View>
  );
}
