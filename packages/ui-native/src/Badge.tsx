import { View, type StyleProp, type ViewStyle } from 'react-native';
import { statusColors, type StatusVariant } from './componentModel';
import { Text } from './Text';
import { useTheme } from './theme';

export interface BadgeProps {
  /** A short label, in sentence case. */
  children: string;
  variant?: StatusVariant;
  style?: StyleProp<ViewStyle>;
}

/** Spectrum 2 style badge with a subtle fill; the label is Geist Mono 12 (metaStrong). */
export function Badge({ children, variant = 'neutral', style }: BadgeProps) {
  const theme = useTheme();
  const { subtleBackground, content } = statusColors(theme.colors, variant);
  return (
    <View
      style={[
        {
          alignSelf: 'flex-start',
          paddingHorizontal: theme.spacing[100],
          paddingVertical: theme.spacing[50],
          borderRadius: theme.cornerRadius.small,
          backgroundColor: subtleBackground,
        },
        style,
      ]}
    >
      <Text variant="metaStrong" style={{ color: content }}>
        {children}
      </Text>
    </View>
  );
}
