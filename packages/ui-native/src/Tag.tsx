import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native';
import { focusRingStyle, useFocusRing } from './focusRing';
import { Glyph } from './Glyph';
import { tagColors, tagHitSlop, tagRemoveLabel } from './tagModel';
import { Text } from './Text';
import { useTheme } from './theme';

export interface TagProps {
  /** What the tag stands for, e.g. a person chosen. */
  children: string;
  /** Pressing the tag removes it. */
  onRemove: () => void;
  /** Can't be removed for now (e.g. while what was chosen is being sent): S2's disabled colours, no presses. */
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * Spectrum 2's removable tag, for things the person has chosen (people in a new chat): the label and
 * a cross, in neutral grey. The whole tag is one button, "Remove Ada Lovelace", whose touch area
 * reaches the platform's target, and keyboard focus draws S2's ring around it. Lay several out in a
 * wrapping row (S2's tag group). Disabled, it takes S2's disabled colours and ignores presses.
 */
export function Tag({ children, onRemove, disabled = false, style }: TagProps) {
  const theme = useTheme();
  const { colors, spacing } = theme;
  const height = theme.controlHeight.small;
  const slop = tagHitSlop(height, theme.minTouchTarget);
  const { focusVisible, focusProps } = useFocusRing();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={tagRemoveLabel(children)}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onRemove}
      hitSlop={{ top: slop, bottom: slop, left: 0, right: 0 }}
      {...focusProps}
      style={({ pressed }) => [
        {
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing[75],
          // At least this tall, and taller with larger text.
          minHeight: height,
          paddingVertical: spacing[50],
          paddingStart: spacing[200],
          paddingEnd: spacing[100],
          borderRadius: theme.cornerRadius.medium,
          borderCurve: 'continuous',
          backgroundColor: tagColors(colors, { pressed, disabled }).background,
        },
        focusRingStyle(colors, focusVisible),
        style,
      ]}
    >
      <Text variant="ui" numberOfLines={1} style={{ color: tagColors(colors, { pressed: false, disabled }).content, flexShrink: 1 }}>
        {children}
      </Text>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Glyph name="clear" color={disabled ? colors.disabledContent : colors.neutralSubduedContent} size={16} />
      </View>
    </Pressable>
  );
}
