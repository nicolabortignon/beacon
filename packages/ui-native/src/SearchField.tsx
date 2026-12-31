import { useRef, useState, type ComponentRef } from 'react';
import { Pressable, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native';
import { Glyph } from './Glyph';
import { useTheme } from './theme';

export interface SearchFieldProps extends Omit<TextInputProps, 'style' | 'value' | 'onChangeText' | 'editable'> {
  /** Accessible name, also shown as the placeholder, e.g. "Search people". */
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  style?: StyleProp<ViewStyle>;
}

/** Spectrum 2 style search field: a pill with a magnifier and, once there's text, a clear button. */
export function SearchField({ label, value, onChangeText, onFocus, onBlur, style, ...props }: SearchFieldProps) {
  const theme = useTheme();
  const { colors, spacing } = theme;
  const [focused, setFocused] = useState(false);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const clearSize = 32;
  // Extends the clear button's hit area to the platform minimum without changing its look.
  const slop = Math.max(0, (theme.minTouchTarget - clearSize) / 2);

  return (
    <View
      style={[
        {
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing[100],
          minHeight: theme.minTouchTarget,
          paddingLeft: spacing[300],
          paddingRight: spacing[100],
          borderWidth: theme.borderWidth[200],
          borderColor: focused ? colors.borderStrong : colors.border,
          borderRadius: 9999,
          borderCurve: 'continuous',
          backgroundColor: colors.backgroundBase,
        },
        style,
      ]}
    >
      <Glyph name="search" color={colors.neutralSubduedContent} />
      <TextInput
        ref={input}
        accessibilityRole="search"
        accessibilityLabel={label}
        placeholder={label}
        placeholderTextColor={colors.detailText}
        selectionColor={colors.accentContent}
        keyboardAppearance={theme.colorScheme}
        value={value}
        onChangeText={onChangeText}
        onFocus={(event) => {
          setFocused(true);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          setFocused(false);
          onBlur?.(event);
        }}
        returnKeyType="search"
        enterKeyHint="search"
        autoCorrect={false}
        clearButtonMode="never"
        style={[theme.textStyle('ui'), { flex: 1, lineHeight: undefined, minHeight: theme.minTouchTarget - 4, color: colors.neutralContent }]}
        {...props}
      />
      {value !== '' ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Clear search"
          hitSlop={slop}
          onPress={() => {
            onChangeText('');
            input.current?.focus();
          }}
          style={({ pressed }) => ({
            width: clearSize,
            height: clearSize,
            borderRadius: clearSize / 2,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: pressed ? colors.gray[200] : 'transparent',
          })}
        >
          <Glyph name="clear" color={colors.neutralSubduedContent} size={18} />
        </Pressable>
      ) : null}
    </View>
  );
}
