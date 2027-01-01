import { useEffect, useRef, useState, type ComponentRef, type Ref } from 'react';
import { AccessibilityInfo, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native';
import { focusRingStyle, useFocusRing } from './focusRing';
import { Text } from './Text';
import { useTheme } from './theme';

export interface TextFieldProps extends Omit<TextInputProps, 'style' | 'editable'> {
  /** Visible label, also used as the accessible name. Sentence case, no colon. */
  label: string;
  /** Helper text under the field, in Geist Mono. Replaced by `errorMessage` when there is one. */
  description?: string;
  /** Puts the field in its invalid state and explains how to fix the value. */
  errorMessage?: string;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  ref?: Ref<ComponentRef<typeof TextInput>>;
}

/** Spectrum 2 style text field: label above, 2px outline, helper or error text below; S2's focus ring with a keyboard. */
export function TextField({
  label,
  description,
  errorMessage,
  disabled = false,
  style,
  onFocus,
  onBlur,
  onPressIn,
  onPressOut,
  onKeyDown,
  onKeyUp,
  multiline = false,
  ref,
  ...props
}: TextFieldProps) {
  const theme = useTheme();
  const { colors, spacing } = theme;
  const [focused, setFocused] = useState(false);
  const { focusVisible, focusProps } = useFocusRing({
    textInput: true,
    onFocus: (event) => {
      setFocused(true);
      onFocus?.(event);
    },
    onBlur: (event) => {
      setFocused(false);
      onBlur?.(event);
    },
    onPressIn,
    onPressOut,
    onKeyDown,
    onKeyUp,
  });
  const invalid = errorMessage !== undefined && errorMessage !== '';
  const helper = invalid ? errorMessage : description;
  const announcedError = useRef<string | undefined>(undefined);

  // Screen readers don't read text that appears later on their own, so announce each new error.
  useEffect(() => {
    if (errorMessage !== undefined && errorMessage !== '' && errorMessage !== announcedError.current) {
      // Queued, so VoiceOver doesn't cut it off right after the button press that caused it.
      AccessibilityInfo.announceForAccessibilityWithOptions(errorMessage, { queue: true });
    }
    announcedError.current = errorMessage === '' ? undefined : errorMessage;
  }, [errorMessage]);

  let borderColor: string = colors.border;
  if (disabled) borderColor = colors.disabledBorder;
  else if (invalid) borderColor = focused ? colors.negativeBorderFocus : colors.negativeBorder;
  else if (focused) borderColor = colors.borderStrong;

  const textStyle = theme.textStyle('ui');
  // Multiline fields (a bio) start four lines tall and keep the ramp's line height.
  const lines = textStyle.lineHeight ?? textStyle.fontSize ?? 17;

  return (
    <View style={[{ gap: spacing[85], alignSelf: 'stretch' }, style]}>
      {/* The input carries the label and helper text for screen readers (once each), so the
          visible copies are hidden from them on both platforms. */}
      <Text variant="ui" tone={disabled ? 'disabled' : 'subdued'} aria-hidden>
        {label}
      </Text>
      <TextInput
        ref={ref}
        accessibilityLabel={label}
        accessibilityHint={helper}
        accessibilityState={{ disabled }}
        editable={!disabled}
        placeholderTextColor={colors.detailText}
        selectionColor={colors.accentContent}
        keyboardAppearance={theme.colorScheme}
        multiline={multiline}
        {...focusProps}
        style={[
          textStyle,
          {
            // Line height on a single-line TextInput misplaces the text on iOS; height does the job.
            lineHeight: multiline ? textStyle.lineHeight : undefined,
            minHeight: multiline ? lines * 4 + spacing[200] * 2 : theme.minTouchTarget,
            textAlignVertical: multiline ? 'top' : 'center',
            paddingHorizontal: spacing[300],
            paddingVertical: multiline ? spacing[200] : spacing[100],
            borderWidth: theme.borderWidth[200],
            borderRadius: theme.cornerRadius.medium,
            borderCurve: 'continuous',
            borderColor,
            backgroundColor: colors.backgroundBase,
            color: disabled ? colors.disabledContent : colors.neutralContent,
          },
          focusRingStyle(colors, focusVisible),
        ]}
        {...props}
      />
      {helper !== undefined && helper !== '' ? (
        <Text variant="meta" tone={invalid ? 'negative' : 'default'} aria-hidden>
          {helper}
        </Text>
      ) : null}
    </View>
  );
}
