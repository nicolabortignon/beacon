import type { ReactNode } from 'react';
import { Pressable, Switch as NativeSwitch, View } from 'react-native';
import { focusRingStyle, useFocusRing } from './focusRing';
import { Glyph } from './Glyph';
import { checkboxColors, radioAppearance, switchColors } from './selectionControlModel';
import { Text } from './Text';
import { useTheme } from './theme';

export interface ChoiceProps {
  /** The visible text, which also names the control for screen readers. */
  label: string;
  checked: boolean;
  /** Checks a radio, or toggles a checkbox. */
  onPress: () => void;
  disabled?: boolean;
  accessibilityHint?: string;
  /** On a filled row, like an option in a card, rather than straight on the background. */
  filled?: boolean;
}

/**
 * A row at least a touch target tall: the control, then its label. Pressed rows turn grey. With
 * keyboard focus, the control draws S2's focus ring around itself, as S2's checkbox and radio do.
 */
function ChoiceRow({
  role,
  label,
  checked,
  onPress,
  disabled = false,
  accessibilityHint,
  filled = false,
  children,
}: ChoiceProps & { role: 'checkbox' | 'radio'; children: (focusVisible: boolean) => ReactNode }) {
  const theme = useTheme();
  const { colors, spacing, cornerRadius } = theme;
  const { focusVisible, focusProps } = useFocusRing();
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={onPress}
      {...focusProps}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing[300],
        minHeight: theme.minTouchTarget,
        paddingVertical: spacing[100],
        paddingHorizontal: filled ? spacing[200] : 0,
        borderRadius: cornerRadius.medium,
        backgroundColor: pressed ? colors.gray[200] : filled ? colors.backgroundLayer1 : 'transparent',
      })}
    >
      {children(focusVisible)}
      <Text variant="ui" tone={disabled ? 'disabled' : 'default'} style={[{ flex: 1 }, disabled ? null : { color: colors.neutralContent }]}>
        {label}
      </Text>
    </Pressable>
  );
}

/** Spectrum 2's checkbox, for choosing any number of options. */
export function Checkbox(props: ChoiceProps) {
  const theme = useTheme();
  const size = theme.controlSize.medium;
  const c = checkboxColors(theme.colors, { checked: props.checked, disabled: props.disabled ?? false });
  return (
    <ChoiceRow {...props} role="checkbox">
      {(focusVisible) => (
        <View
          style={[
            {
              width: size,
              height: size,
              borderRadius: theme.cornerRadius.small,
              borderWidth: theme.borderWidth[200],
              borderColor: c.border,
              backgroundColor: c.fill,
              alignItems: 'center',
              justifyContent: 'center',
            },
            focusRingStyle(theme.colors, focusVisible),
          ]}
        >
          {props.checked ? <Glyph name="check" color={c.tick} size={size - 4} /> : null}
        </View>
      )}
    </ChoiceRow>
  );
}

/** Spectrum 2's radio button, for choosing one option; put the options in a `radiogroup`. */
export function Radio(props: ChoiceProps) {
  const theme = useTheme();
  const size = theme.controlSize.medium;
  const { borderColor, borderWidth } = radioAppearance(theme.colors, size, { checked: props.checked, disabled: props.disabled ?? false });
  return (
    <ChoiceRow {...props} role="radio">
      {(focusVisible) => <View style={[{ width: size, height: size, borderRadius: size / 2, borderWidth, borderColor }, focusRingStyle(theme.colors, focusVisible)]} />}
    </ChoiceRow>
  );
}

export interface SwitchProps {
  value: boolean;
  onValueChange: (value: boolean) => void;
  /** Names the switch for screen readers; show the same words beside it. */
  accessibilityLabel: string;
  accessibilityHint?: string;
  disabled?: boolean;
}

/**
 * The platform's own switch, in Spectrum 2's neutral colours. With keyboard focus (Android; iOS draws
 * its own highlight), a pill-shaped S2 focus ring goes around it.
 */
export function Switch({ value, onValueChange, accessibilityLabel, accessibilityHint, disabled = false }: SwitchProps) {
  const { colors } = useTheme();
  const c = switchColors(colors, { disabled });
  const { focusVisible, focusProps } = useFocusRing();
  return (
    // The wrapper draws the ring, and notes touches for it, since the native switch handles its own.
    // It hugs the switch, centred across the row it sits in beside its label, and the ring is an
    // outline, so neither changes the layout.
    <View
      onTouchStart={focusProps.onPressIn}
      onTouchEnd={focusProps.onPressOut}
      style={[{ alignSelf: 'center', borderRadius: 9999, borderCurve: 'continuous' }, focusRingStyle(colors, focusVisible)]}
    >
      <NativeSwitch
        value={value}
        onValueChange={onValueChange}
        disabled={disabled}
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={accessibilityHint}
        onFocus={focusProps.onFocus}
        onBlur={focusProps.onBlur}
        onKeyDown={focusProps.onKeyDown}
        onKeyUp={focusProps.onKeyUp}
        trackColor={{ true: c.trackOn, false: c.trackOff }}
        ios_backgroundColor={c.trackOff}
        thumbColor={c.thumb}
      />
    </View>
  );
}
