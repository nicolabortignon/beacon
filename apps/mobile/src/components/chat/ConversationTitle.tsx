import { ConversationAvatar, useTheme } from '@beacon/ui-native';
import { Text as NativeText, View, useWindowDimensions } from 'react-native';
import { headerTitleMaxWidth, type ConversationAvatarFields } from '@/lib/chat/model';

/** A one-to-one's avatar in the header: the thread's size. A group's are the list's, 20. */
const HEADER_AVATAR_SIZE = 32;

export interface ConversationTitleProps {
  /** The conversation's title (`conversationTitle`), also the screen's `title`. */
  title: string;
  /** Who its avatar shows (`conversationAvatar`). */
  avatar: ConversationAvatarFields;
}

/**
 * A conversation's header title: who it's with, as its row in the list shows them (the other
 * person's photo or initials, or a group's first three members overlapping with "+N" under them),
 * then its name on one line in the header's type, ending in "…" when it's long. The name is the
 * screen's heading for screen readers, as the native title was; the avatars are hidden, since the
 * name says who it's with. A fixed size, as the native title it replaces: the bar doesn't grow.
 */
export function ConversationTitle({ title, avatar }: ConversationTitleProps) {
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
      <NativeText
        accessibilityRole="header"
        allowFontScaling={false}
        numberOfLines={1}
        style={{ flexShrink: 1, fontFamily, fontWeight, fontSize, color: theme.colors.titleText }}
      >
        {title}
      </NativeText>
    </View>
  );
}
