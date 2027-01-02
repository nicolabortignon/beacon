import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native';
import type { AvatarGroupPerson } from './avatarGroupModel';
import type { AvatarPhoto } from './avatarModel';
import { tombstoneColors, type ChatMessageDeletion } from './chatThreadModel';
import { ConversationAvatar } from './ConversationAvatar';
import {
  CONVERSATION_AVATAR_SIZE,
  CONVERSATION_AVATAR_SLOT,
  conversationLabel,
  conversationPreview,
  conversationTime,
  hasUnread,
} from './conversationListItemModel';
import { focusRingStyle, useFocusRing } from './focusRing';
import { NotificationBadge } from './NotificationBadge';
import { Text } from './Text';
import { useTheme } from './theme';

export interface ConversationListItemProps {
  /** The conversation's id, which `onPress` is called with. */
  id: string;
  /** The group's name, or the other members' names; a one-to-one's avatar shows its initials. */
  name: string;
  /**
   * In a one-to-one, the other person's account id, which gives their initials their colour. Leave it
   * out for a group.
   */
  avatarId?: string;
  /** In a one-to-one, the other person's photo, over their initials, as `Avatar` takes it. */
  avatarPhoto?: AvatarPhoto | null;
  /**
   * A group's members besides the reader, in the server's order (those there longest first; it lists
   * up to 5), with their photos. The first 3 show as overlapping avatars, with "+N" under them for
   * the rest. Leave it out for a one-to-one; a group with no one listed shows its name's initials in
   * grey.
   */
  members?: readonly AvatarGroupPerson[];
  /**
   * A group's number of people, the reader included, as the server counts them: "+N" counts the
   * others from it, and the row's accessible name says it ("20 people"). Leave it out for a one-to-one.
   */
  memberCount?: number;
  /** Plain text of the last message; subdued, at most 2 lines. */
  excerpt?: string | null;
  /**
   * How the last message was deleted, when it was: in place of an excerpt, the row says what the
   * thread's tombstone says ("Removed by a moderator", or "This message was deleted"), in Geist Mono
   * as the tombstone does.
   */
  lastMessageDeletion?: ChatMessageDeletion;
  /** When the conversation was last active (ISO 8601), shown as "5 minutes ago". */
  lastActivityAt: string;
  /** While above zero, the name is bold and a badge shows the count ("99+" above 99). */
  unreadCount: number;
  /**
   * In a one-to-one, the other person is active now (Betelgeuse): a dot on their avatar, and
   * "active now" after their name in the row's accessible name. Ignored for a group.
   */
  isActive?: boolean;
  onPress: (id: string) => void;
  /**
   * The time now, for "5 minutes ago". Pass a clock that ticks, such as the app's `useNow()`, so the
   * time moves on; defaults to the time of the render.
   */
  now?: Date | number;
  style?: StyleProp<ViewStyle>;
}

/**
 * A conversation in the chat list: the other person's avatar, or a group's first three members
 * overlapping with "+N" under them (`ConversationAvatar`), in a leading slot as wide as those three
 * in every row; its name (bold while unread) over an excerpt of the last message (or, deleted, what
 * its tombstone says, in Geist Mono); and how long ago it was active over the unread badge. One
 * button for screen readers, "Design team, 20 people, 3 unread, 5 minutes ago. Ada: see you at 3"
 * (the avatars are hidden: the name and the size say who it's with, and "active now" what a
 * one-to-one's presence dot shows), at least the platform's touch
 * target tall; pressed rows turn grey, never the accent, and keyboard focus draws S2's ring just
 * inside.
 */
export function ConversationListItem({
  id,
  name,
  avatarId,
  avatarPhoto,
  members,
  memberCount,
  excerpt,
  lastMessageDeletion,
  lastActivityAt,
  unreadCount,
  isActive = false,
  onPress,
  now,
  style,
}: ConversationListItemProps) {
  const theme = useTheme();
  const { colors, spacing } = theme;
  const { focusVisible, focusProps } = useFocusRing();
  const time = conversationTime(lastActivityAt, now ?? Date.now());
  const unread = hasUnread(unreadCount);
  const directActive = isActive && memberCount === undefined;
  const label = conversationLabel({ name, memberCount, unreadCount, time, excerpt, lastMessageDeletion, isActive: directActive });
  const preview = conversationPreview(excerpt, lastMessageDeletion);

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
      {/* The same slot in every row, so names line up down the list. At least: "+N" in very large
          text may widen it rather than be cut short. */}
      <View style={{ minWidth: CONVERSATION_AVATAR_SLOT, minHeight: CONVERSATION_AVATAR_SIZE, alignItems: 'center', justifyContent: 'center' }}>
        <ConversationAvatar
          name={name}
          avatarId={avatarId}
          avatarPhoto={avatarPhoto}
          members={members}
          memberCount={memberCount}
          size={CONVERSATION_AVATAR_SIZE}
          isActive={directActive}
        />
      </View>
      <View style={{ flex: 1, gap: spacing[50] }}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: spacing[200] }}>
          {/* Same size read or unread, so marking it read changes only the weight. */}
          <Text variant={unread ? 'titleSm' : 'ui'} numberOfLines={1} style={{ flex: 1, color: colors.titleText }}>
            {name}
          </Text>
          <Text variant="meta">{time}</Text>
        </View>
        {preview !== null || unread ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[200] }}>
            {preview?.isTombstone === true ? (
              <Text variant="meta" numberOfLines={1} style={{ flex: 1, color: tombstoneColors(colors).text }}>
                {preview.text}
              </Text>
            ) : preview !== null ? (
              <Text tone="subdued" numberOfLines={2} style={{ flex: 1 }}>
                {preview.text}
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
