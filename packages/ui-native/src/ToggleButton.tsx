// Follows S2's `ToggleButton` (`ToggleButton.tsx` in @react-spectrum/s2 1.9.0): a button that stays
// on or off, with a text label (which may start with an emoji). S2 gap: the kit had only an icon
// `ActionButton`. Colours come from `toggleButtonColors` (selected is the neutral fill, never the
// accent); the visible button is S2's small or medium control height from `packages/tokens`, inside
// a pressable area of at least the platform's touch target (44pt, 48dp). Screen readers hear a toggle
// button and whether it's on; a long press (chat's "who reacted") is offered as an accessibility
// action too, with its label. A disabled one never toggles (not by a screen reader's activate either)
// but keeps its long press, by touch and by name (`toggleButtonBehaviour`). Keyboard focus draws S2's
// focus ring.

import { Pressable, View, type AccessibilityActionEvent, type StyleProp, type ViewStyle } from 'react-native';
import { focusRingStyle, useFocusRing } from './focusRing';
import { Text } from './Text';
import { useTheme } from './theme';
import { toggleButtonAccessibility, toggleButtonActionResult, toggleButtonBehaviour, toggleButtonColors, toggleButtonPadding } from './toggleButtonModel';

export interface ToggleButtonProps {
  /** What it shows, e.g. "👍 3". */
  children: string;
  /** Its accessible name when the text alone doesn't say it, e.g. "Like, 3 people, including you". */
  accessibilityLabel?: string;
  accessibilityHint?: string;
  isSelected: boolean;
  /** Called with the state it should take: the opposite of `isSelected`. */
  onChange: (isSelected: boolean) => void;
  /** A long press, also offered to screen readers as the action `longPressLabel` names. It still works while disabled. */
  onLongPress?: () => void;
  /** The long press's name for screen readers, e.g. "Show who reacted". Required with `onLongPress`. */
  longPressLabel?: string;
  isDisabled?: boolean;
  /** No fill until selected or pressed (S2's `isQuiet`). */
  isQuiet?: boolean;
  /** S2's small (the default) or medium control height. */
  size?: 'S' | 'M';
  style?: StyleProp<ViewStyle>;
}

export function ToggleButton({
  children,
  accessibilityLabel,
  accessibilityHint,
  isSelected,
  onChange,
  onLongPress,
  longPressLabel,
  isDisabled = false,
  isQuiet = false,
  size = 'S',
  style,
}: ToggleButtonProps) {
  const theme = useTheme();
  const { colors, spacing } = theme;
  const { focusVisible, focusProps } = useFocusRing();
  const height = size === 'S' ? theme.controlHeight.small : theme.controlHeight.medium;
  const inset = toggleButtonPadding({ height, minTouchTarget: theme.minTouchTarget });
  const a11y = toggleButtonAccessibility({ selected: isSelected, disabled: isDisabled });
  const behaviour = toggleButtonBehaviour({ disabled: isDisabled, longPressLabel: onLongPress !== undefined ? (longPressLabel ?? null) : null });

  const handleAction = (event: AccessibilityActionEvent) => {
    const result = toggleButtonActionResult(event.nativeEvent.actionName, { disabled: isDisabled });
    if (result === 'toggle') onChange(!isSelected);
    else if (result === 'longpress') onLongPress?.();
  };

  return (
    <Pressable
      accessibilityRole={a11y.role}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={a11y.state}
      accessibilityActions={behaviour.actions === undefined ? undefined : [...behaviour.actions]}
      onAccessibilityAction={behaviour.actions === undefined ? undefined : handleAction}
      // Off only when it can do nothing: a disabled one with a long press keeps it (its state says disabled).
      disabled={behaviour.pressDisabled}
      onPress={behaviour.toggles ? () => onChange(!isSelected) : undefined}
      onLongPress={onLongPress}
      {...focusProps}
      // The touch target reaches past the visible button, above and below it.
      style={[{ minWidth: theme.minTouchTarget, paddingVertical: inset, justifyContent: 'center' }, style]}
    >
      {({ pressed }) => {
        const { background, label } = toggleButtonColors(colors, { selected: isSelected, pressed, disabled: isDisabled, quiet: isQuiet });
        return (
          <View
            style={[
              {
                minHeight: height,
                minWidth: height,
                paddingHorizontal: spacing[200],
                borderRadius: height / 2,
                alignItems: 'center',
                justifyContent: 'center',
                flexDirection: 'row',
                backgroundColor: background,
              },
              focusRingStyle(colors, focusVisible),
            ]}
          >
            <Text variant="ui" numberOfLines={1} style={{ color: label }}>
              {children}
            </Text>
          </View>
        );
      }}
    </Pressable>
  );
}
