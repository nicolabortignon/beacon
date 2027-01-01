// The reaction picker: a tray (the mobile shell's stand-in for popovers) with Beacon's seven
// reactions. Each is a button named by its label; the person's current reaction is marked selected.
// Opening it with a long press gives a haptic tap, and so does choosing. Screen reader users open it
// from the reaction button's actions. The choice is passed on once the tray has gone, so an alert
// about it isn't lost on iOS, which drops alerts shown while a modal is being dismissed.

import { REACTION_EMOJI, REACTION_TYPES, type ReactionType } from '@beacon/core';
import { Button, Text, Tray, useTheme } from '@beacon/ui-native';
import { useRef } from 'react';
import { Pressable, Text as NativeText, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { REACTION_LABELS } from '@/lib/engagement/reactions';
import { hapticTap } from '@/lib/feedback';

export interface ReactionPickerProps {
  visible: boolean;
  /** The person's reaction, shown as selected. */
  current: ReactionType | null;
  /** A reaction, or null to remove the person's reaction. */
  onChoose: (reaction: ReactionType | null) => void;
  onClose: () => void;
  /** What's being reacted to, e.g. "Post by Ada Lovelace", read out with the tray. */
  subject: string;
}

export function ReactionPicker({ visible, current, onChoose, onClose, subject }: ReactionPickerProps) {
  const theme = useTheme();
  const { colors, spacing, cornerRadius } = theme;
  const insets = useSafeAreaInsets();
  // The reaction chosen, waiting for the tray to go; only the first choice counts.
  const chosen = useRef<{ readonly reaction: ReactionType | null } | null>(null);
  const choose = (reaction: ReactionType | null) => {
    if (chosen.current !== null) return;
    chosen.current = { reaction };
    hapticTap('choose');
    onClose();
  };
  const dismissed = () => {
    const choice = chosen.current;
    chosen.current = null;
    if (choice !== null) onChoose(choice.reaction);
  };
  return (
    <Tray
      visible={visible}
      onClose={onClose}
      onDismiss={dismissed}
      bottomInset={insets.bottom}
      accessibilityLabel={`Reactions for the ${subject.toLocaleLowerCase('en-GB')}`}
    >
      <View style={{ paddingHorizontal: spacing[400], paddingVertical: spacing[200], gap: spacing[75] }}>
        <Text variant="titleSm" accessibilityRole="header">
          Choose a reaction
        </Text>
        <Text variant="meta">{subject}</Text>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: spacing[300], rowGap: spacing[100] }}>
        {REACTION_TYPES.map((type) => {
          const selected = current === type;
          return (
            <View key={type} style={{ width: '25%', padding: spacing[50] }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={REACTION_LABELS[type]}
                accessibilityState={{ selected }}
                accessibilityHint={selected ? 'Your reaction' : undefined}
                onPress={() => choose(type)}
                style={({ pressed }) => ({
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: spacing[75],
                  minHeight: theme.minTouchTarget + spacing[400],
                  paddingVertical: spacing[100],
                  borderRadius: cornerRadius.large,
                  borderCurve: 'continuous',
                  borderWidth: theme.borderWidth[200],
                  borderColor: selected ? colors.neutralContent : 'transparent',
                  backgroundColor: pressed ? colors.gray[200] : selected ? colors.neutralSubtleBackground : 'transparent',
                })}
              >
                {/* The platform's own emoji font draws it; nothing is downloaded. */}
                <NativeText style={{ fontSize: 30, lineHeight: 36 }} accessible={false}>
                  {REACTION_EMOJI[type]}
                </NativeText>
                <Text variant={selected ? 'metaStrong' : 'meta'} numberOfLines={1} style={{ color: colors.neutralContent }}>
                  {REACTION_LABELS[type]}
                </Text>
              </Pressable>
            </View>
          );
        })}
      </View>
      {current !== null ? (
        <View style={{ paddingHorizontal: spacing[400], paddingTop: spacing[300] }}>
          <Button variant="secondary" onPress={() => choose(null)} accessibilityHint={`Removes your ${REACTION_LABELS[current]} reaction`}>
            Remove reaction
          </Button>
        </View>
      ) : null}
      <View style={{ paddingHorizontal: spacing[400], paddingTop: spacing[200] }}>
        <Button variant="secondary" fillStyle="outline" onPress={onClose}>
          Cancel
        </Button>
      </View>
    </Tray>
  );
}
