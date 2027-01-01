// A reaction summary: the most used reactions and the total. Pressed, it opens "Who reacted".

import type { ReactionSummary } from '@beacon/core';
import { REACTION_EMOJI } from '@beacon/core';
import { Text, useTheme } from '@beacon/ui-native';
import { Pressable, Text as NativeText, View } from 'react-native';
import { reactionSummaryLabel, topReactions } from '@/lib/engagement/reactions';

export interface ReactionSummaryButtonProps {
  summary: ReactionSummary;
  onPress: () => void;
  /** Smaller emoji under comments. */
  compact?: boolean;
}

export function ReactionSummaryButton({ summary, onPress, compact = false }: ReactionSummaryButtonProps) {
  const theme = useTheme();
  const { colors, spacing, cornerRadius } = theme;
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
      <Text variant="meta">{summary.total.toLocaleString('en-GB')}</Text>
    </Pressable>
  );
}
