import type { ReactNode } from 'react';
import { Pressable, Switch as NativeSwitch, View } from 'react-native';
import { combinedLabel } from './componentModel';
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
  /** A line under the label that explains the option, in Geist Mono; screen readers hear it as a hint. */
  description?: string;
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
  description,
  accessibilityHint,
  filled = false,
  children,
}: ChoiceProps & { role: 'checkbox' | 'radio'; children: (focusVisible: boolean) => ReactNode }) {
  const theme = useTheme();
  const { colors, spacing, cornerRadius } = theme;
  const { focusVisible, focusProps } = useFocusRing();
  const hasDescription = description !== undefined && description.trim() !== '';
  const hint = combinedLabel([hasDescription ? description : null, accessibilityHint]);
  const labelStyle = theme.textStyle('ui');
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityHint={hint === '' ? undefined : hint}
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={onPress}
      {...focusProps}
      style={({ pressed }) => ({
        flexDirection: 'row',
        // With a description, the control lines up with the label's first line, as in S2.
        alignItems: hasDescription ? 'flex-start' : 'center',
        gap: spacing[300],
        minHeight: theme.minTouchTarget,
        paddingVertical: spacing[100],
        paddingHorizontal: filled ? spacing[200] : 0,
        borderRadius: cornerRadius.medium,
        backgroundColor: pressed ? colors.gray[200] : filled ? colors.backgroundLayer1 : 'transparent',
      })}
    >
      <View style={hasDescription ? { marginTop: Math.max(0, ((labelStyle.lineHeight ?? 0) - theme.controlSize.medium) / 2) } : null}>
        {children(focusVisible)}
      </View>
      <View style={{ flex: 1, gap: spacing[50] }}>
        <Text variant="ui" tone={disabled ? 'disabled' : 'default'} style={disabled ? null : { color: colors.neutralContent }}>
          {label}
        </Text>
        {hasDescription ? (
          <Text variant="meta" tone={disabled ? 'disabled' : 'subdued'}>
            {description}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

/** Spectrum 2's checkbox, for choosing any number of options. */
export function Checkbox(props: ChoiceProps) {
  return (
    <ChoiceRow {...props} role="checkbox">
      {(focusVisible) => <CheckboxBox checked={props.checked} disabled={props.disabled ?? false} focusVisible={focusVisible} />}
    </ChoiceRow>
  );
}

/**
 * The checkbox's box alone, for rows that are checkboxes themselves (a selectable `ListItem`). It draws
 * S2's focus ring around itself only when asked: `Checkbox` asks, while a selectable `ListItem` rings
 * the whole row instead, as S2's list view does.
 */
export function CheckboxBox({ checked, disabled, focusVisible = false }: { checked: boolean; disabled: boolean; focusVisible?: boolean }) {
  const theme = useTheme();
  const size = theme.controlSize.medium;
  const c = checkboxColors(theme.colors, { checked, disabled });
  return (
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
      {checked ? <Glyph name="check" color={c.tick} size={size - 4} /> : null}
    </View>
  );
}

export interface RadioProps extends ChoiceProps {
  /** Its group has an error: the ring turns negative, as in S2. `RadioGroup` sets it. */
  invalid?: boolean;
}

/** Spectrum 2's radio button, for choosing one option; put the options in a `RadioGroup`. */
export function Radio({ invalid = false, ...props }: RadioProps) {
  const theme = useTheme();
  const size = theme.controlSize.medium;
  const { borderColor, borderWidth } = radioAppearance(theme.colors, size, { checked: props.checked, disabled: props.disabled ?? false, invalid });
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
