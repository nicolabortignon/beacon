import { Text as NativeText, View, type StyleProp, type ViewStyle } from 'react-native';
import { avatarColors, avatarFontSize, initials, initialsForSize } from './componentModel';
import { useTheme } from './theme';

export interface AvatarProps {
  /** The person's name; the avatar shows its initials. */
  name: string;
  /** Their account ID, which picks the circle's colour from the Spectrum 2 palette. Grey without. */
  id?: string;
  /** Diameter in points. */
  size?: number;
  style?: StyleProp<ViewStyle>;
}

/**
 * A person's initials in a circle of their own Spectrum 2 colour, the same as on the web. Decorative:
 * hidden from screen readers, because the name is always shown next to it.
 */
export function Avatar({ name, id, size = 40, style }: AvatarProps) {
  const theme = useTheme();
  const { background, content } = avatarColors(theme.colors, theme.colorScheme, id);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: background,
          alignItems: 'center',
          justifyContent: 'center',
        },
        style,
      ]}
    >
      {/* Fixed size: scaled-up initials would overflow the circle, and the name next to it scales. Below 28, one initial. */}
      <NativeText
        allowFontScaling={false}
        numberOfLines={1}
        style={[theme.textStyle('ui', 700), { fontSize: avatarFontSize(size), lineHeight: undefined, color: content }]}
      >
        {initialsForSize(initials(name), size)}
      </NativeText>
    </View>
  );
}
