import { useEffect, useState, type ReactNode } from 'react';
import { Animated, I18nManager, Pressable, Switch as NativeSwitch, View, type StyleProp, type ViewStyle } from 'react-native';
import { focusRingStyle, useFocusRing } from './focusRing';
import { Glyph } from './Glyph';
import { EASE_IN_OUT } from './motion';
import {
  SWITCH_GEOMETRY,
  checkboxColors,
  choiceAccessibility,
  radioAppearance,
  s2SwitchColors,
  switchColors,
  switchHandleTransform,
  type ChoiceRole,
} from './selectionControlModel';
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

interface ChoiceRowProps extends ChoiceProps {
  role: ChoiceRole;
  /** After the label, as in a settings list, rather than before it. */
  controlAtEnd?: boolean;
  style?: StyleProp<ViewStyle>;
  children: (focusVisible: boolean) => ReactNode;
}

/**
 * A row at least a touch target tall: the control, then its label (or the label, then the control).
 * The whole row is one element for screen readers and one focus stop, and the whole row responds to
 * a tap. Pressed rows turn grey. With keyboard focus, the control draws S2's focus ring around
 * itself, as S2's checkbox, radio and switch do.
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
  controlAtEnd = false,
  style,
  children,
}: ChoiceRowProps) {
  const theme = useTheme();
  const { colors, spacing, cornerRadius } = theme;
  const { focusVisible, focusProps } = useFocusRing();
  const hasDescription = description !== undefined && description.trim() !== '';
  // A control before the label lines up with its first line, as in S2; one at the end is centred
  // across the row, as in iOS and Android settings.
  const alignToFirstLine = hasDescription && !controlAtEnd;
  const labelStyle = theme.textStyle('ui');
  const control = (
    <View style={alignToFirstLine ? { marginTop: Math.max(0, ((labelStyle.lineHeight ?? 0) - theme.controlSize.medium) / 2) } : null}>
      {children(focusVisible)}
    </View>
  );
  return (
    <Pressable
      {...choiceAccessibility(role, { label, description, accessibilityHint, checked, disabled })}
      disabled={disabled}
      onPress={onPress}
      {...focusProps}
      style={({ pressed }) => [
        {
          flexDirection: 'row',
          alignItems: alignToFirstLine ? 'flex-start' : 'center',
          gap: spacing[300],
          minHeight: theme.minTouchTarget,
          paddingVertical: spacing[100],
          paddingHorizontal: filled ? spacing[200] : 0,
          borderRadius: cornerRadius.medium,
          backgroundColor: pressed ? colors.gray[200] : filled ? colors.backgroundLayer1 : 'transparent',
        },
        style,
      ]}
    >
      {controlAtEnd ? null : control}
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
      {controlAtEnd ? control : null}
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
 * its own highlight), a pill-shaped S2 focus ring goes around it. For a switch with its label beside
 * it, use `SwitchRow`, where the whole row toggles.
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

export interface SwitchRowProps {
  /** Says what's on ("Email me about mentions"), not "Enable…"; names the switch for screen readers. */
  label: string;
  /** A line under the label, in Geist Mono; screen readers hear it as a hint. */
  description?: string;
  isSelected: boolean;
  /** Called with the new value when the row is tapped or activated. */
  onChange: (isSelected: boolean) => void;
  isDisabled?: boolean;
  style?: StyleProp<ViewStyle>;
}

/*
 * SwitchRow: Spectrum 2's Switch with its label, in a row that toggles as a whole.
 *
 * - S2 gap: S2 1.9.0 `Switch` is a web component (React Aria's `SwitchField`), and the kit's `Switch`
 *   is the platform control: 51 × 31pt on iOS, labelled by the screen around it, where only the
 *   control responds to a tap (audit N9). A platform switch inside a row would also stay a second
 *   focus stop for Android keyboards (React Native can't make it unfocusable), and it can't draw S2's
 *   outlined off state (N8). So the row draws S2's track and handle itself, as the kit already draws
 *   S2's checkbox and radio.
 * - What it composes: the kit's `ChoiceRow` (the Pressable, label, description, pressed grey) with
 *   the control at the end, as in iOS and Android settings rows; S2 puts the switch before its label.
 * - Tokens: S2's medium switch at the touch scale, `switch-control-width-medium` by `control-size-
 *   medium` (34 × 20) with a `border-width-200` outline (`SWITCH_GEOMETRY`); colours from
 *   `s2SwitchColors` (gray-25, gray-800, the neutral background, gray-400 disabled); label `ui`,
 *   description `meta` (Geist Mono 12), row `spacing-100`/`spacing-300`, `corner-radius-medium`, at
 *   least `minTouchTarget` tall. The handle moves over S2's 150ms with S2's ease-in-out, on the native
 *   driver, and mirrors in right-to-left layouts.
 * - Behaviour: one element with the `switch` role, the label as its name, the description as its
 *   hint, and `checked` and `disabled` states; VoiceOver and TalkBack say "on" or "off". Tapping
 *   anywhere on the row, or activating it with a keyboard, a D-pad or a screen reader, toggles it.
 *   With keyboard focus, S2's focus ring goes round the track.
 * - Exit: a native S2 Switch from React Spectrum, if one ever exists.
 */
export function SwitchRow({ label, description, isSelected, onChange, isDisabled = false, style }: SwitchRowProps) {
  return (
    <ChoiceRow
      role="switch"
      controlAtEnd
      label={label}
      description={description}
      checked={isSelected}
      onPress={() => onChange(!isSelected)}
      disabled={isDisabled}
      style={style}
    >
      {(focusVisible) => <SwitchTrack selected={isSelected} disabled={isDisabled} focusVisible={focusVisible} />}
    </ChoiceRow>
  );
}

/** S2's `transition: 'default'`: 150ms on its ease-in-out curve. */
const SWITCH_MOTION = { duration: 150, easing: EASE_IN_OUT };

/**
 * S2's switch, drawn: the handle slides and grows from off to on. Like the platform switches, it
 * moves with Reduce Motion on too; it's a short move within the control.
 */
function SwitchTrack({ selected, disabled, focusVisible }: { selected: boolean; disabled: boolean; focusVisible: boolean }) {
  const { colors } = useTheme();
  const g = SWITCH_GEOMETRY;
  const c = s2SwitchColors(colors, { selected, disabled });
  const [progress] = useState(() => new Animated.Value(selected ? 1 : 0));
  useEffect(() => {
    const animation = Animated.timing(progress, { toValue: selected ? 1 : 0, ...SWITCH_MOTION, useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [progress, selected]);
  const off = switchHandleTransform(g, 0, I18nManager.isRTL);
  const on = switchHandleTransform(g, 1, I18nManager.isRTL);
  return (
    <View
      style={[
        {
          flexDirection: 'row',
          alignItems: 'center',
          width: g.trackWidth,
          height: g.trackHeight,
          borderRadius: g.trackHeight / 2,
          borderWidth: g.borderWidth,
          borderColor: c.trackBorder,
          backgroundColor: c.track,
        },
        focusRingStyle(colors, focusVisible),
      ]}
    >
      <Animated.View
        style={{
          width: g.handleSize,
          height: g.handleSize,
          borderRadius: g.handleSize / 2,
          backgroundColor: c.handle,
          transform: [
            { translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [off.translateX, on.translateX] }) },
            { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [off.scale, on.scale] }) },
          ],
        }}
      />
    </View>
  );
}
