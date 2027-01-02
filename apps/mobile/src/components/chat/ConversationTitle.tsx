import { ACTIVE_NOW_TEXT, ConversationAvatar, StatusLight, useTheme } from '@beacon/ui-native';
import { Text as NativeText, View, useWindowDimensions } from 'react-native';
import { headerTitleMaxWidth, type ConversationAvatarFields } from '@/lib/chat/model';

/** A one-to-one's avatar in the header: the thread's size. A group's are the list's, 20. */
const HEADER_AVATAR_SIZE = 32;

export interface ConversationTitleProps {
  /** The conversation's title (`conversationTitle`), also the screen's `title`. */
  title: string;
  /** Who its avatar shows (`conversationAvatar`). */
  avatar: ConversationAvatarFields;
  /** A one-to-one's other person is active now (Betelgeuse): "Active now" under the name. */
  isActive?: boolean;
}

/**
 * A conversation's header title: who it's with, as its row in the list shows them (the other
 * person's photo or initials, or a group's first three members overlapping with "+N" under them),
 * then its name on one line in the header's type, ending in "…" when it's long. The name is the
 * screen's heading for screen readers, as the native title was; the avatars are hidden, since the
 * name says who it's with. A fixed size, as the native title it replaces: the bar doesn't grow.
 *
 * In a one-to-one whose other person is active now, a positive `StatusLight` says "Active now" under
 * the name (Spectrum 2's piece for a status in words; no dot on the avatar as well), read after the
 * heading, and by Android's screen readers as it comes (a live region).
 */
export function ConversationTitle({ title, avatar, isActive = false }: ConversationTitleProps) {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const { fontFamily, fontWeight, fontSize } = theme.textStyle('titleSm');
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.spacing[200],
        maxWidth: headerTitleMaxWidth(width, theme.minTouchTarget, theme.spacing[400]),
      }}
    >
      <ConversationAvatar name={title} {...avatar} size={HEADER_AVATAR_SIZE} />
      <View style={{ flexShrink: 1 }}>
        <NativeText
          accessibilityRole="header"
          allowFontScaling={false}
          numberOfLines={1}
          style={{ fontFamily, fontWeight, fontSize, color: theme.colors.titleText }}
        >
          {title}
        </NativeText>
        {isActive ? (
          <StatusLight variant="positive" size="S" isLive allowFontScaling={false}>
            {ACTIVE_NOW_TEXT}
          </StatusLight>
        ) : null}
      </View>
    </View>
  );
}
