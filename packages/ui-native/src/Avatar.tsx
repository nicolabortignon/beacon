import { Text as NativeText, View, type StyleProp, type ViewStyle } from 'react-native';
import { avatarColors, avatarFontSize, avatarGlyphSize, avatarInitials } from './componentModel';
import { Glyph } from './Glyph';
import { useTheme } from './theme';

export interface AvatarProps {
  /** The person's name; the avatar shows its initials (a generic person when it has no Latin letters). */
  name: string;
  /** Their account ID, which picks the circle's colour from the Spectrum 2 palette. Grey without. */
  id?: string;
  /** Diameter in points. */
  size?: number;
  style?: StyleProp<ViewStyle>;
}

/**
 * A person's initials in a circle of their own Spectrum 2 colour, the same as on the web. For a name
 * without Latin letters, a generic person on a neutral circle instead, as Spectrum's avatar guidance
 * asks (and as the web does). Decorative: hidden from screen readers, because the name is always
 * shown next to it.
 */
export function Avatar({ name, id, size = 40, style }: AvatarProps) {
  const theme = useTheme();
  const letters = avatarInitials(name, size);
  const { background, content } = avatarColors(theme.colors, theme.colorScheme, letters === null ? undefined : id);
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
      {letters === null ? (
        <Glyph name="person" color={content} size={avatarGlyphSize(size)} />
      ) : (
        // Fixed size: scaled-up initials would overflow the circle, and the name next to it scales.
        // Below 28, one initial.
        <NativeText
          allowFontScaling={false}
          numberOfLines={1}
          style={[theme.textStyle('ui', 700), { fontSize: avatarFontSize(size), lineHeight: undefined, color: content }]}
        >
          {letters}
        </NativeText>
      )}
    </View>
  );
}
