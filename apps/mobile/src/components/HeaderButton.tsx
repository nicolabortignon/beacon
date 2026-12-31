import { useTheme } from '@beacon/ui-native';
import { ActivityIndicator, Pressable, Text as NativeText } from 'react-native';

export interface HeaderButtonProps {
  /** A verb in sentence case: "Post", "Save", "Cancel". */
  label: string;
  onPress: () => void;
  /** The screen's one high-emphasis action, in accent blue. */
  primary?: boolean;
  disabled?: boolean;
  /** Shows a spinner and ignores presses. */
  busy?: boolean;
  accessibilityHint?: string;
}

/** A text button for a native header, with a platform-sized hit area. */
export function HeaderButton({ label, onPress, primary = false, disabled = false, busy = false, accessibilityHint }: HeaderButtonProps) {
  const theme = useTheme();
  const { colors } = theme;
  const color = disabled ? colors.disabledContent : primary ? colors.accentContent : colors.neutralContent;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      hitSlop={8}
      style={({ pressed }) => ({
        minHeight: theme.minTouchTarget,
        minWidth: theme.minTouchTarget,
        paddingHorizontal: theme.spacing[100],
        alignItems: 'center',
        justifyContent: 'center',
        opacity: pressed ? 0.6 : 1,
      })}
    >
      {busy ? (
        <ActivityIndicator color={colors.neutralSubduedContent} />
      ) : (
        <NativeText style={[theme.textStyle('ui', primary ? 700 : 500), { color }]}>{label}</NativeText>
      )}
    </Pressable>
  );
}
