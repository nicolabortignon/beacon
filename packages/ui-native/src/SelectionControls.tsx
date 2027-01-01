import type { ReactNode } from 'react';
import { Pressable, Switch as NativeSwitch, View } from 'react-native';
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

/** A row at least a touch target tall: the control, then its label. Pressed rows turn grey. */
function ChoiceRow({ role, label, checked, onPress, disabled = false, accessibilityHint, filled = false, children }: ChoiceProps & { role: 'checkbox' | 'radio'; children: ReactNode }) {
  const theme = useTheme();
  const { colors, spacing, cornerRadius } = theme;
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={onPress}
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
      {children}
      <Text variant="ui" tone={disabled ? 'disabled' : 'default'} style={[{ flex: 1 }, disabled ? null : { color: colors.neutralContent }]}>
        {label}
      </Text>
    </Pressable>
  );
}

/** Spectrum 2's checkbox, for choosing any number of options. */
export function Checkbox(props: ChoiceProps) {
  return (
    <ChoiceRow {...props} role="checkbox">
      <CheckboxBox checked={props.checked} disabled={props.disabled ?? false} />
    </ChoiceRow>
  );
}

/** The checkbox's box alone, for rows that are checkboxes themselves (a selectable `ListItem`). */
export function CheckboxBox({ checked, disabled }: { checked: boolean; disabled: boolean }) {
  const theme = useTheme();
  const size = theme.controlSize.medium;
  const c = checkboxColors(theme.colors, { checked, disabled });
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: theme.cornerRadius.small,
        borderWidth: theme.borderWidth[200],
        borderColor: c.border,
        backgroundColor: c.fill,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {checked ? <Glyph name="check" color={c.tick} size={size - 4} /> : null}
    </View>
  );
}

/** Spectrum 2's radio button, for choosing one option; put the options in a `radiogroup`. */
export function Radio(props: ChoiceProps) {
  const theme = useTheme();
  const size = theme.controlSize.medium;
  const { borderColor, borderWidth } = radioAppearance(theme.colors, size, { checked: props.checked, disabled: props.disabled ?? false });
  return (
    <ChoiceRow {...props} role="radio">
      <View style={{ width: size, height: size, borderRadius: size / 2, borderWidth, borderColor }} />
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

/** The platform's own switch, in Spectrum 2's neutral colours. */
export function Switch({ value, onValueChange, accessibilityLabel, accessibilityHint, disabled = false }: SwitchProps) {
  const { colors } = useTheme();
  const c = switchColors(colors, { disabled });
  return (
    <NativeSwitch
      value={value}
      onValueChange={onValueChange}
      disabled={disabled}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      trackColor={{ true: c.trackOn, false: c.trackOff }}
      ios_backgroundColor={c.trackOff}
      thumbColor={c.thumb}
    />
  );
}
