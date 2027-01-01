import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native';
import {
  ACKNOWLEDGE_VARIANT,
  ANNOUNCEMENT_EYEBROW,
  acknowledgeLabel,
  announcementLabel,
  announcementMeta,
} from './announcementBannerModel';
import { Button } from './Button';
import { statusColors } from './componentModel';
import { Text } from './Text';
import { useTheme } from './theme';

export interface AnnouncementBannerProps {
  title: string;
  authorName: string;
  /** The group it was posted in, when there is one. */
  groupName?: string | null;
  /** Already formatted, e.g. "5 minutes ago". */
  time: string;
  /** The start of the announcement, shown in at most 3 lines. */
  excerpt: string;
  /** Opens the full announcement. */
  onOpen: () => void;
  /**
   * Acknowledges the announcement. Once that has succeeded the banner leaves the list and can't say
   * anything, so the screen announces `ANNOUNCEMENT_ACKNOWLEDGED_MESSAGE` with `AccessibilityInfo`
   * (queued), as it does for other saves.
   */
  onAcknowledge: () => void;
  /** While the acknowledgement is being sent: the button ignores presses and, after a second, shows a spinner. */
  isAcknowledging?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * A company announcement pinned above the feed until it's acknowledged: an "Announcement" eyebrow,
 * the title, author · group · time, an excerpt and an Acknowledge button. Bordered in the
 * informative colour like an inline alert. The text opens the announcement as one element for
 * screen readers; Acknowledge stays separately reachable.
 */
export function AnnouncementBanner({
  title,
  authorName,
  groupName,
  time,
  excerpt,
  onOpen,
  onAcknowledge,
  isAcknowledging = false,
  style,
}: AnnouncementBannerProps) {
  const theme = useTheme();
  const { colors, spacing, cornerRadius } = theme;
  return (
    <View
      style={[
        {
          gap: spacing[300],
          padding: spacing[300],
          borderWidth: theme.borderWidth[200],
          borderColor: statusColors(colors, 'informative').visual,
          borderRadius: cornerRadius.large,
          borderCurve: 'continuous',
          backgroundColor: colors.backgroundBase,
        },
        style,
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={announcementLabel({ title, authorName, groupName, time, excerpt })}
        accessibilityHint="Opens the announcement"
        onPress={onOpen}
        style={({ pressed }) => ({
          gap: spacing[100],
          // The pressed grey reaches a little past the text, inside the banner's padding.
          margin: -spacing[100],
          padding: spacing[100],
          borderRadius: cornerRadius.medium,
          borderCurve: 'continuous',
          backgroundColor: pressed ? colors.gray[200] : 'transparent',
        })}
      >
        <Text variant="metaStrong">{ANNOUNCEMENT_EYEBROW}</Text>
        <Text variant="title">{title}</Text>
        <Text variant="meta">{announcementMeta(authorName, groupName, time)}</Text>
        <Text numberOfLines={3}>{excerpt}</Text>
      </Pressable>
      <View style={{ alignItems: 'flex-start' }}>
        <Button
          variant={ACKNOWLEDGE_VARIANT}
          isPending={isAcknowledging}
          onPress={onAcknowledge}
          accessibilityLabel={acknowledgeLabel(title)}
          accessibilityHint="Confirms you’ve read the announcement"
        >
          Acknowledge
        </Button>
      </View>
    </View>
  );
}
