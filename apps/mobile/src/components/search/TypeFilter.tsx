import type { SearchType } from '@beacon/core';
import { useTheme } from '@beacon/ui-native';
import { Platform, Pressable, ScrollView, Text as NativeText } from 'react-native';
import { SEARCH_TYPE_LABELS } from '@/lib/search';

// As the kit's SegmentedControl does: React Native gives the `tab` role no iOS trait, so there
// segments are buttons that say their position themselves.
const IOS = Platform.OS === 'ios';

export interface TypeFilterProps {
  types: readonly SearchType[];
  value: SearchType;
  onChange: (type: SearchType) => void;
}

/**
 * The search types as a row of pills that scrolls sideways when it doesn't fit, rather than
 * squeezing five labels into equal segments. Looks and reads like the kit's SegmentedControl:
 * selection is neutral (a dark border on the base layer), never the accent.
 */
export function TypeFilter({ types, value, onChange }: TypeFilterProps) {
  const theme = useTheme();
  const { colors, spacing } = theme;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityRole="tablist"
      accessibilityLabel="Search in"
      contentContainerStyle={{ gap: spacing[100], paddingVertical: spacing[50] }}
      keyboardShouldPersistTaps="handled"
    >
      {types.map((type, index) => {
        const selected = type === value;
        return (
          <Pressable
            key={type}
            accessibilityRole={IOS ? 'button' : 'tab'}
            accessibilityLabel={SEARCH_TYPE_LABELS[type]}
            accessibilityValue={IOS ? { text: `tab, ${index + 1} of ${types.length}` } : undefined}
            accessibilityState={{ selected }}
            onPress={selected ? undefined : () => onChange(type)}
            style={({ pressed }) => ({
              minHeight: theme.minTouchTarget,
              minWidth: theme.minTouchTarget,
              justifyContent: 'center',
              alignItems: 'center',
              paddingHorizontal: spacing[300],
              borderRadius: 9999,
              borderCurve: 'continuous',
              borderWidth: theme.borderWidth[200],
              borderColor: selected ? colors.gray[900] : 'transparent',
              backgroundColor: selected ? colors.gray[25] : pressed ? colors.gray[200] : colors.gray[100],
            })}
          >
            <NativeText style={[theme.textStyle('ui', 500), { color: selected ? colors.neutralContent : colors.neutralSubduedContent }]}>
              {SEARCH_TYPE_LABELS[type]}
            </NativeText>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}
