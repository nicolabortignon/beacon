import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native';
import {
  ACKNOWLEDGE_VARIANT,
  ANNOUNCEMENT_EYEBROW,
  ANNOUNCEMENT_KIND_VARIANT,
  acknowledgeLabel,
  announcementActionLabel,
  announcementLabel,
  announcementMeta,
} from './announcementBannerModel';
import { Badge } from './Badge';
import { Button } from './Button';
import { focusRingStyle, useFocusRing } from './focusRing';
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
  /** Whether it asks to be acknowledged (the default). When false, the button says Dismiss. */
  requiresAcknowledgement?: boolean;
  /** Whether the reader can acknowledge or dismiss it (the default); false for their own, with no button. */
  canAcknowledge?: boolean;
  /**
   * Acknowledges the announcement. Once that has succeeded the banner leaves the list and can't say
   * anything, so the screen announces `announcementDoneMessage(requiresAcknowledgement)` with `AccessibilityInfo`
   * (queued), as it does for other saves.
   */
  onAcknowledge: () => void;
  /** While the acknowledgement is being sent: the button ignores presses and, after a second, shows a spinner. */
  isAcknowledging?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * A company announcement pinned above the feed until it's acknowledged: an "Announcement" badge
 * (neutral, as on the web), the title, author · group · time, an excerpt and an Acknowledge button.
 * A neutral card on layer 1 with a hairline grey border, as on the web: calm, and no extra blue
 * beside the unread dots. The text opens the announcement as one element for screen readers;
 * Acknowledge stays separately reachable.
 */
export function AnnouncementBanner({
  title,
  authorName,
  groupName,
  time,
  excerpt,
  onOpen,
  requiresAcknowledgement = true,
  canAcknowledge = true,
  onAcknowledge,
  isAcknowledging = false,
  style,
}: AnnouncementBannerProps) {
  const theme = useTheme();
  const { colors, spacing, cornerRadius } = theme;
  const { focusVisible, focusProps } = useFocusRing();
  return (
    <View
      style={[
        {
          gap: spacing[300],
          padding: spacing[300],
          borderWidth: theme.borderWidth[100],
          borderColor: colors.gray[200],
          borderRadius: cornerRadius.large,
          borderCurve: 'continuous',
          backgroundColor: colors.backgroundLayer1,
        },
        style,
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={announcementLabel({ title, authorName, groupName, time, excerpt })}
        accessibilityHint="Opens the announcement"
        onPress={onOpen}
        {...focusProps}
        style={({ pressed }) => [
          {
            gap: spacing[100],
            // The pressed grey reaches a little past the text, inside the banner's padding.
            margin: -spacing[100],
            padding: spacing[100],
            borderRadius: cornerRadius.medium,
            borderCurve: 'continuous',
            backgroundColor: pressed ? colors.gray[200] : 'transparent',
          },
          // The ring fits in the rest of the banner's padding.
          focusRingStyle(colors, focusVisible),
        ]}
      >
        <Badge variant={ANNOUNCEMENT_KIND_VARIANT}>{ANNOUNCEMENT_EYEBROW}</Badge>
        <Text variant="title">{title}</Text>
        <Text variant="meta">{announcementMeta(authorName, groupName, time)}</Text>
        <Text numberOfLines={3}>{excerpt}</Text>
      </Pressable>
      {canAcknowledge ? (
        <View style={{ alignItems: 'flex-start' }}>
          <Button
            variant={ACKNOWLEDGE_VARIANT}
            isPending={isAcknowledging}
            onPress={onAcknowledge}
            accessibilityLabel={acknowledgeLabel(title, requiresAcknowledgement)}
            accessibilityHint={requiresAcknowledgement ? 'Confirms you’ve read the announcement' : 'Removes it from the top of your feed'}
          >
            {announcementActionLabel(requiresAcknowledgement)}
          </Button>
        </View>
      ) : null}
    </View>
  );
}
