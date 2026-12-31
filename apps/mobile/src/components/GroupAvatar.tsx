import { initials, useTheme } from '@beacon/ui-native';
import { Text as NativeText, View } from 'react-native';

/**
 * A group's initials on a grey rounded square (people get circles). Decorative: hidden from screen
 * readers, because the group's name is always shown next to it.
 */
export function GroupAvatar({ name, size = 44 }: { name: string; size?: number }) {
  const theme = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: theme.cornerRadius.large,
        borderCurve: 'continuous',
        backgroundColor: theme.colors.gray[200],
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {/* Fixed size: scaled-up initials would overflow the tile, and the name next to it scales. */}
      <NativeText
        allowFontScaling={false}
        numberOfLines={1}
        style={[theme.textStyle('ui', 700), { fontSize: Math.max(14, Math.round(size * 0.38)), lineHeight: undefined, color: theme.colors.gray[800] }]}
      >
        {initials(name)}
      </NativeText>
    </View>
  );
}
