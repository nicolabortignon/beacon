import { Text as NativeText, View, type StyleProp, type ViewStyle } from 'react-native';
import { BADGE_TEXT_STYLE, badgeBox, badgeColors, badgeContent } from './badgeModel';
import { useTheme } from './theme';

export interface NotificationBadgeProps {
  /**
   * The count: a circle for one digit, a pill for two, "99+" above 99. Leave it out for an
   * indicator-only dot; zero or less hides the badge.
   */
  value?: number | null;
  /**
   * Exposes the badge to screen readers under this name. Usually left out: the element the badge
   * belongs to says the count in its own label (see `unreadLabel`), and the badge stays hidden.
   */
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * Spectrum 2 style notification badge for new or unread activity: white Geist Mono 12 on the accent
 * colour. For counts on the tab bar, see `tabBarBadgeOptions`.
 */
export function NotificationBadge({ value, accessibilityLabel, style }: NotificationBadgeProps) {
  const theme = useTheme();
  const content = badgeContent(value);
  if (content === null) return null;
  const box = badgeBox(content.shape);
  const colors = badgeColors(theme.colors);
  const exposed = accessibilityLabel !== undefined;
  return (
    <View
      accessible={exposed}
      accessibilityRole={exposed ? 'image' : undefined}
      accessibilityLabel={accessibilityLabel}
      accessibilityElementsHidden={!exposed}
      importantForAccessibility={exposed ? 'yes' : 'no-hide-descendants'}
      style={[{ ...box, alignSelf: 'flex-start', alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background }, style]}
    >
      {content.text !== null ? (
        // Fixed size, like the platforms' own badges: scaled-up digits would overflow the circle, and
        // the count is also in the label of the element the badge belongs to.
        <NativeText
          allowFontScaling={false}
          numberOfLines={1}
          style={[
            theme.textStyle(BADGE_TEXT_STYLE),
            { color: colors.content, lineHeight: box.height, includeFontPadding: false, textAlignVertical: 'center' },
          ]}
        >
          {content.text}
        </NativeText>
      ) : null}
    </View>
  );
}
