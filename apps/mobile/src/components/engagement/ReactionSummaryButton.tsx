// A reaction summary: the most used reactions, the faces of the last people to react (a post's,
// Canopus slice 5), and the total. Pressed, it opens "Who reacted". The faces are the top of that
// list and decorative: the label stays the reactions and their counts, and there's no "+N", because
// the total already says how many.

import type { ReactionSummary, UserSummary } from '@beacon/core';
import { REACTION_EMOJI } from '@beacon/core';
import { AvatarGroup, Text, useTheme } from '@beacon/ui-native';
import { Pressable, Text as NativeText, View } from 'react-native';
import { usePhotoSource } from '@/components/PersonAvatar';
import { FACE_SIZE, faceAvatars } from '@/lib/engagement/footer';
import { reactionSummaryLabel, topReactions } from '@/lib/engagement/reactions';

export interface ReactionSummaryButtonProps {
  summary: ReactionSummary;
  onPress: () => void;
  /** Smaller emoji under comments. */
  compact?: boolean;
  /** The last people to react, newest first, between the emoji and the total: a post's (comments have none). */
  people?: readonly UserSummary[];
}

export function ReactionSummaryButton({ summary, onPress, compact = false, people = [] }: ReactionSummaryButtonProps) {
  const theme = useTheme();
  const { colors, spacing, cornerRadius } = theme;
  const photoSource = usePhotoSource();
  const emojiSize = compact ? 14 : 17;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={reactionSummaryLabel(summary)}
      accessibilityHint="Shows who reacted"
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing[75],
        minHeight: theme.minTouchTarget,
        minWidth: theme.minTouchTarget,
        paddingHorizontal: spacing[100],
        marginHorizontal: -spacing[100],
        borderRadius: cornerRadius.medium,
        backgroundColor: pressed ? colors.gray[200] : 'transparent',
      })}
    >
      <View style={{ flexDirection: 'row', gap: spacing[25] }}>
        {topReactions(summary).map((type) => (
          <NativeText key={type} style={{ fontSize: emojiSize, lineHeight: emojiSize + 4 }}>
            {REACTION_EMOJI[type]}
          </NativeText>
        ))}
      </View>
      {/* On the post card's surface (layer 1), which the faces' rings take. */}
      {people.length > 0 ? <AvatarGroup people={faceAvatars(people, photoSource)} size={FACE_SIZE} background="layer1" decorative /> : null}
      <Text variant="meta">{summary.total.toLocaleString('en-GB')}</Text>
    </Pressable>
  );
}
