import { ProgressCircle, useTheme } from '@beacon/ui-native';
import { Pressable, Text as NativeText, View } from 'react-native';

export interface HeaderButtonProps {
  /** A verb in sentence case: "Post", "Save", "Cancel". */
  label: string;
  onPress: () => void;
  /** The screen's one high-emphasis action, in accent blue. */
  primary?: boolean;
  disabled?: boolean;
  /** Shows a progress circle and ignores presses. */
  busy?: boolean;
  /** What screen readers hear when it says more than fits on screen ("Add 3 people" for "Add"); the label otherwise. */
  accessibilityLabel?: string;
  accessibilityHint?: string;
}

/** A text button for a native header, with a platform-sized hit area. */
export function HeaderButton({ label, onPress, primary = false, disabled = false, busy = false, accessibilityLabel, accessibilityHint }: HeaderButtonProps) {
  const theme = useTheme();
  const { colors } = theme;
  const color = (pressed: boolean) =>
    disabled ? colors.disabledContent : primary ? (pressed ? colors.accentContentDown : colors.accentContent) : pressed ? colors.neutralContentDown : colors.neutralContent;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      hitSlop={theme.spacing[100]}
      style={{
        minHeight: theme.minTouchTarget,
        minWidth: theme.minTouchTarget,
        paddingHorizontal: theme.spacing[100],
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {({ pressed }) =>
        busy ? (
          // The button says it's busy; screen readers skip the circle.
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <ProgressCircle size="S" />
          </View>
        ) : (
          <NativeText style={[theme.textStyle('ui', primary ? 700 : 500), { color: color(pressed) }]}>{label}</NativeText>
        )
      }
    </Pressable>
  );
}
