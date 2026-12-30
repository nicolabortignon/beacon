import { useState, type ComponentRef, type Ref } from 'react';
import { TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native';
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

/** Spectrum 2 style text field: label above, 2px outline, helper or error text below. */
export function TextField({
  label,
  description,
  errorMessage,
  disabled = false,
  style,
  onFocus,
  onBlur,
  ref,
  ...props
}: TextFieldProps) {
  const theme = useTheme();
  const { colors, spacing } = theme;
  const [focused, setFocused] = useState(false);
  const invalid = errorMessage !== undefined && errorMessage !== '';
  const helper = invalid ? errorMessage : description;

  let borderColor: string = colors.gray[300];
  if (disabled) borderColor = colors.disabledBorder;
  else if (invalid) borderColor = focused ? colors.negativeBorderFocus : colors.negativeBorder;
  else if (focused) borderColor = colors.gray[800];

  return (
    <View style={[{ gap: spacing[85], alignSelf: 'stretch' }, style]}>
      <Text variant="ui" tone={disabled ? 'disabled' : 'subdued'} importantForAccessibility="no">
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
        onFocus={(event) => {
          setFocused(true);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          setFocused(false);
          onBlur?.(event);
        }}
        style={[
          theme.textStyle('ui'),
          {
            // Line height on a single-line TextInput misplaces the text on iOS; height does the job.
            lineHeight: undefined,
            minHeight: theme.minTouchTarget,
            paddingHorizontal: spacing[300],
            paddingVertical: spacing[100],
            borderWidth: theme.borderWidth[200],
            borderRadius: theme.cornerRadius.medium,
            borderCurve: 'continuous',
            borderColor,
            backgroundColor: colors.backgroundBase,
            color: disabled ? colors.disabledContent : colors.neutralContent,
          },
        ]}
        {...props}
      />
      {helper !== undefined && helper !== '' ? (
        <Text variant="meta" tone={invalid ? 'negative' : 'default'} accessibilityLiveRegion={invalid ? 'polite' : 'none'}>
          {helper}
        </Text>
      ) : null}
    </View>
  );
}
