import { Text as NativeText, View, type StyleProp, type ViewStyle } from 'react-native';
import { avatarFontSize, initials } from './componentModel';
import { useTheme } from './theme';

export interface AvatarProps {
  /** The person's name; the avatar shows its initials. */
  name: string;
  /** Diameter in points. */
  size?: number;
  style?: StyleProp<ViewStyle>;
}

/**
 * A person's initials in a grey circle (neutral, so it never competes with the accent). Decorative:
 * hidden from screen readers, because the name is always shown next to it.
 */
export function Avatar({ name, size = 40, style }: AvatarProps) {
  const theme = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: theme.colors.gray[200],
          alignItems: 'center',
          justifyContent: 'center',
        },
        style,
      ]}
    >
      {/* Fixed size: scaled-up initials would overflow the circle, and the name next to it scales. */}
      <NativeText
        allowFontScaling={false}
        numberOfLines={1}
        style={[theme.textStyle('ui', 700), { fontSize: avatarFontSize(size), lineHeight: undefined, color: theme.colors.gray[800] }]}
      >
        {initials(name)}
      </NativeText>
    </View>
  );
}
