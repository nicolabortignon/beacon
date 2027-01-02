import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native';
import { Avatar } from './Avatar';
import { conversationLabel, conversationTime, hasUnread } from './conversationListItemModel';
import { focusRingStyle, useFocusRing } from './focusRing';
import { NotificationBadge } from './NotificationBadge';
import { Text } from './Text';
import { useTheme } from './theme';

export interface ConversationListItemProps {
  /** The conversation's id, which `onPress` is called with. */
  id: string;
  /** The group's name, or the other members' names; the avatar shows its initials. */
  name: string;
  /**
   * In a one-to-one, the other person's account id, which gives their initials their colour. Leave it
   * out for a group: its initials are grey.
   */
  avatarId?: string;
  /** Plain text of the last message; subdued, at most 2 lines. */
  excerpt?: string | null;
  /** When the conversation was last active (ISO 8601), shown as "5 minutes ago". */
  lastActivityAt: string;
  /** While above zero, the name is bold and a badge shows the count ("99+" above 99). */
  unreadCount: number;
  onPress: (id: string) => void;
  /**
   * The time now, for "5 minutes ago". Pass a clock that ticks, such as the app's `useNow()`, so the
   * time moves on; defaults to the time of the render.
   */
  now?: Date | number;
  style?: StyleProp<ViewStyle>;
}

/**
 * A conversation in the chat list: its initials, its name (bold while unread) over an excerpt of the
 * last message, and how long ago it was active over the unread badge. One button for screen readers,
 * "Design team, 3 unread, 5 minutes ago. Ada: see you at 3", at least the platform's touch target
 * tall; pressed rows turn grey, never the accent, and keyboard focus draws S2's ring just inside.
 */
export function ConversationListItem({
  id,
  name,
  avatarId,
  excerpt,
  lastActivityAt,
  unreadCount,
  onPress,
  now,
  style,
}: ConversationListItemProps) {
  const theme = useTheme();
  const { colors, spacing } = theme;
  const { focusVisible, focusProps } = useFocusRing();
  const time = conversationTime(lastActivityAt, now ?? Date.now());
  const unread = hasUnread(unreadCount);
  const label = conversationLabel({ name, unreadCount, time, excerpt });
  const hasExcerpt = excerpt !== undefined && excerpt !== null && excerpt.trim() !== '';

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => onPress(id)}
      {...focusProps}
      style={({ pressed }) => [
        {
          flexDirection: 'row',
          alignItems: 'center',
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
      <Avatar name={name} id={avatarId} size={40} />
      <View style={{ flex: 1, gap: spacing[50] }}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: spacing[200] }}>
          {/* Same size read or unread, so marking it read changes only the weight. */}
          <Text variant={unread ? 'titleSm' : 'ui'} numberOfLines={1} style={{ flex: 1, color: colors.titleText }}>
            {name}
          </Text>
          <Text variant="meta">{time}</Text>
        </View>
        {hasExcerpt || unread ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[200] }}>
            {hasExcerpt ? (
              <Text tone="subdued" numberOfLines={2} style={{ flex: 1 }}>
                {excerpt}
              </Text>
            ) : (
              <View style={{ flex: 1 }} />
            )}
            {/* Hidden from screen readers: the row's label says the count. */}
            <NotificationBadge value={unreadCount} style={{ alignSelf: 'center' }} />
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}
