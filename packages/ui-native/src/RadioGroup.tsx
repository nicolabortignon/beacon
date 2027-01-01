// S2's RadioGroup (`RadioGroup.tsx` in @react-spectrum/s2), rebuilt on React Native, where S2's web
// components don't run: a label, the radios in a column, then help text or an error message.

import { Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import { FieldHelpText, useAnnouncedError } from './FieldHelpText';
import { fieldHelp } from './fieldModel';
import { radioOptionStates, type RadioGroupOption } from './radioGroupModel';
import { Radio } from './SelectionControls';
import { Text } from './Text';
import { useTheme } from './theme';

export type { RadioGroupOption } from './radioGroupModel';

export interface RadioGroupProps<T extends string> {
  /** The question, shown above the options and naming the group, e.g. "Why are you reporting this?". */
  label: string;
  options: readonly RadioGroupOption<T>[];
  /** The chosen option, or null before anything is chosen. */
  value: T | null;
  onChange: (value: T) => void;
  /** Help under the options, in Geist Mono. Replaced by `errorMessage` when there is one. */
  description?: string;
  /** Puts the group in its invalid state (negative radios, S2's alert icon) and says how to fix it, e.g. "Choose a reason". */
  errorMessage?: string;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}

// iOS reads no name for a group of controls, so VoiceOver reads the visible label before the
// options. Android's TalkBack names the group itself, so there the visible label is hidden from it.
const IOS = Platform.OS === 'ios';

/**
 * Spectrum 2's radio group, for choosing one of a few options that are all worth seeing at once (a
 * report's reason). Options are rows at least a touch target tall, with neutral selection, never the
 * accent; each draws S2's focus ring with a keyboard. An error turns the radios negative and shows
 * under them after an alert icon, and is read out when it appears.
 */
export function RadioGroup<T extends string>({ label, options, value, onChange, description, errorMessage, disabled = false, style }: RadioGroupProps<T>) {
  const { spacing } = useTheme();
  const help = fieldHelp(description, errorMessage);
  const invalid = help?.invalid === true;
  useAnnouncedError(errorMessage);

  return (
    <View style={[{ gap: spacing[85], alignSelf: 'stretch' }, style]}>
      <Text variant="ui" tone={disabled ? 'disabled' : 'subdued'} aria-hidden={!IOS}>
        {label}
      </Text>
      <View accessibilityRole="radiogroup" accessibilityLabel={label} accessibilityState={{ disabled }}>
        {radioOptionStates(options, { value, disabled, invalid }).map((option) => (
          <Radio
            key={option.value}
            label={option.label}
            description={option.description}
            checked={option.checked}
            disabled={option.disabled}
            invalid={option.invalid}
            onPress={() => onChange(option.value)}
          />
        ))}
      </View>
      <FieldHelpText help={help} disabled={disabled} />
    </View>
  );
}
