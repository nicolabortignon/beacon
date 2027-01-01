import { useState, type ComponentRef, type Ref } from 'react';
import { TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native';
import { FieldHelpText, useAnnouncedError } from './FieldHelpText';
import { fieldBorderColor, fieldHelp, fieldPadding } from './fieldModel';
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

/**
 * Spectrum 2 style text field: label above, 2px outline, helper or error text below (the error after
 * S2's alert icon); S2's padding and border colours, and its focus ring with a keyboard.
 */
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
  const [hovered, setHovered] = useState(false);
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
  const help = fieldHelp(description, errorMessage);
  const invalid = help?.invalid === true;
  useAnnouncedError(errorMessage);

  const borderColor = fieldBorderColor(colors, { focused, hovered, invalid, disabled });
  const textStyle = theme.textStyle('ui');
  const lineHeight = textStyle.lineHeight ?? textStyle.fontSize ?? 17;
  const border = theme.borderWidth[200];
  const padding = fieldPadding(theme.minTouchTarget, lineHeight, border);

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
        accessibilityHint={help?.text}
        accessibilityState={{ disabled }}
        editable={!disabled}
        placeholderTextColor={colors.detailText}
        selectionColor={colors.accentContent}
        keyboardAppearance={theme.colorScheme}
        multiline={multiline}
        {...focusProps}
        // A pointer over the field (an iPad trackpad) darkens its border, as S2's hover does.
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        style={[
          textStyle,
          {
            // Line height on a single-line TextInput misplaces the text on iOS; height does the job.
            lineHeight: multiline ? textStyle.lineHeight : undefined,
            // Multiline fields (a bio) start four lines tall.
            minHeight: multiline ? lineHeight * 4 + padding.vertical * 2 + border * 2 : theme.minTouchTarget,
            textAlignVertical: multiline ? 'top' : 'center',
            paddingHorizontal: padding.horizontal,
            paddingVertical: padding.vertical,
            borderWidth: border,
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
      <FieldHelpText help={help} disabled={disabled} hidden />
    </View>
  );
}
