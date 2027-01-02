import { useCallback, useRef, useState, type ComponentRef, type Ref } from 'react';
import { Pressable, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native';
import { fieldBorderColor } from './fieldModel';
import { focusRingStyle, useFocusRing } from './focusRing';
import { Glyph } from './Glyph';
import { useTheme } from './theme';

export interface SearchFieldProps extends Omit<TextInputProps, 'style' | 'value' | 'onChangeText' | 'editable'> {
  /** Accessible name, also shown as the placeholder, e.g. "Search people". */
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  style?: StyleProp<ViewStyle>;
  /** The text input, for moving screen-reader focus back to it (React 19 passes `ref` as a prop). */
  ref?: Ref<ComponentRef<typeof TextInput>>;
}

/**
 * Spectrum 2 style search field: a pill with a magnifier and, once there's text, a clear button. The
 * pill draws S2's focus ring when the field has keyboard focus.
 */
export function SearchField({ label, value, onChangeText, onFocus, onBlur, onPressIn, onPressOut, onKeyDown, onKeyUp, style, ref, ...props }: SearchFieldProps) {
  const theme = useTheme();
  const { colors, spacing } = theme;
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const input = useRef<ComponentRef<typeof TextInput> | null>(null);
  const setInput = useCallback(
    (node: ComponentRef<typeof TextInput> | null) => {
      input.current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref !== null && ref !== undefined) ref.current = node;
    },
    [ref],
  );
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

  return (
    <View
      // A pointer over the field (an iPad trackpad) darkens its border, as S2's hover does.
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={[
        {
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing[100],
          minHeight: theme.minTouchTarget,
          paddingLeft: spacing[300],
          paddingRight: spacing[100],
          borderWidth: theme.borderWidth[200],
          borderColor: fieldBorderColor(colors, { focused, hovered, invalid: false, disabled: false }),
          borderRadius: 9999,
          borderCurve: 'continuous',
          backgroundColor: colors.backgroundBase,
        },
        focusRingStyle(colors, focusVisible),
        style,
      ]}
    >
      <Glyph name="search" color={colors.neutralSubduedContent} />
      <TextInput
        ref={setInput}
        accessibilityRole="search"
        accessibilityLabel={label}
        placeholder={label}
        placeholderTextColor={colors.detailText}
        selectionColor={colors.accentContent}
        keyboardAppearance={theme.colorScheme}
        value={value}
        onChangeText={onChangeText}
        {...focusProps}
        returnKeyType="search"
        enterKeyHint="search"
        autoCorrect={false}
        clearButtonMode="never"
        style={[theme.textStyle('ui'), { flex: 1, lineHeight: undefined, minHeight: theme.minTouchTarget - 4, color: colors.neutralContent }]}
        {...props}
      />
      {value !== '' ? (
        <ClearButton
          onPress={() => {
            onChangeText('');
            input.current?.focus();
          }}
        />
      ) : null}
    </View>
  );
}

const CLEAR_SIZE = 32;

/** Its own component, so its focus ring starts afresh each time it appears. */
function ClearButton({ onPress }: { onPress: () => void }) {
  const theme = useTheme();
  const { colors } = theme;
  const { focusVisible, focusProps } = useFocusRing();
  // Extends the clear button's hit area to the platform minimum without changing its look.
  const slop = Math.max(0, (theme.minTouchTarget - CLEAR_SIZE) / 2);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Clear search"
      hitSlop={slop}
      onPress={onPress}
      {...focusProps}
      style={({ pressed }) => [
        {
          width: CLEAR_SIZE,
          height: CLEAR_SIZE,
          borderRadius: CLEAR_SIZE / 2,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: pressed ? colors.gray[200] : 'transparent',
        },
        focusRingStyle(colors, focusVisible),
      ]}
    >
      <Glyph name="clear" color={colors.neutralSubduedContent} size={18} />
    </Pressable>
  );
}
