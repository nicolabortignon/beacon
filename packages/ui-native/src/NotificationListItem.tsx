import { Pressable, Text as NativeText, View, type StyleProp, type ViewStyle } from 'react-native';
import { Avatar } from './Avatar';
import type { AvatarPhoto } from './avatarModel';
import { badgeBox } from './badgeModel';
import { focusRingStyle, useFocusRing } from './focusRing';
import { NotificationBadge } from './NotificationBadge';
import { notificationLabel, notificationSummary } from './notificationListItemModel';
import { Text } from './Text';
import { useTheme } from './theme';

export interface NotificationListItemProps {
  /** Who did it; bold, and the avatar's initials. */
  actorName: string;
  /** Their account ID, which gives the avatar their own Spectrum 2 colour, as everywhere else. Grey without. */
  actorId?: string;
  /** Their photo, over their initials, as `Avatar` takes it. */
  actorPhoto?: AvatarPhoto | null;
  /** What they did, in sentence case without a full stop: "mentioned you in", "replied to your post in". */
  action: string;
  /** Where or what it happened to, in bold, e.g. a group's name. */
  target?: string | null;
  /** A short quote from the post or comment; subdued, at most 2 lines. */
  excerpt?: string | null;
  /** Already formatted, e.g. "5 minutes ago". */
  time: string;
  /** Shows the unread dot, and the label starts with "Unread". */
  isUnread?: boolean;
  onPress: () => void;
  /** What pressing does, e.g. "Opens the post". */
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * A notification in a list: the actor's avatar, "**Ada Lovelace** mentioned you in **Design**", an
 * excerpt and the time, with a dot while unread. One button for screen readers, at least the
 * platform's touch target tall; pressed rows turn grey, and keyboard focus draws S2's ring just inside.
 */
export function NotificationListItem({
  actorName,
  actorId,
  actorPhoto,
  action,
  target,
  excerpt,
  time,
  isUnread = false,
  onPress,
  accessibilityHint,
  style,
}: NotificationListItemProps) {
  const theme = useTheme();
  const { colors, spacing } = theme;
  const { focusVisible, focusProps } = useFocusRing();
  const segments = notificationSummary(actorName, action, target);
  const label = notificationLabel({ actorName, action, target, excerpt, time, isUnread });
  const hasExcerpt = excerpt !== undefined && excerpt !== null && excerpt.trim() !== '';

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      {...focusProps}
      style={({ pressed }) => [
        {
          flexDirection: 'row',
          alignItems: 'flex-start',
          gap: spacing[300],
          minHeight: theme.minTouchTarget,
          paddingVertical: spacing[200],
          paddingHorizontal: spacing[300],
          backgroundColor: pressed ? colors.gray[200] : 'transparent',
        },
        focusRingStyle(colors, focusVisible, 'inside'),
        style,
      ]}
    >
      <Avatar name={actorName} id={actorId} photo={actorPhoto} size={40} />
      <View style={{ flex: 1, gap: spacing[50] }}>
        <Text>
          {segments.map((segment, index) => (
            // The segments are fixed for a row, so their position is the key.
            <NativeText key={index} style={segment.strong ? [theme.textStyle('bodySm', 700), { color: colors.titleText }] : undefined}>
              {segment.text}
            </NativeText>
          ))}
        </Text>
        {hasExcerpt ? (
          <Text tone="subdued" numberOfLines={2}>
            {excerpt}
          </Text>
        ) : null}
        <Text variant="meta">{time}</Text>
      </View>
      {/* The dot keeps its space when read, so marking a row read doesn't move its text. */}
      <View style={{ width: badgeBox('dot').minWidth, alignSelf: 'center' }}>{isUnread ? <NotificationBadge /> : null}</View>
    </Pressable>
  );
}
