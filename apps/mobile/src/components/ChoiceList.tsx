import { Text, useTheme } from '@beacon/ui-native';
import { Pressable, StyleSheet, View } from 'react-native';

export interface Choice<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly description?: string;
  /** Shown and spoken when the choice can't be picked. */
  readonly disabledReason?: string;
}

export interface ChoiceListProps<T extends string> {
  /** The question, shown above and used as the group's accessible name. */
  label: string;
  choices: readonly Choice<T>[];
  value: T;
  onChange: (value: T) => void;
}

/** Radio buttons with a description each, on a raised layer: one row per choice, a touch target tall. */
export function ChoiceList<T extends string>({ label, choices, value, onChange }: ChoiceListProps<T>) {
  const theme = useTheme();
  const { colors, spacing, cornerRadius } = theme;
  return (
    <View style={{ gap: spacing[85] }}>
      <Text variant="ui" tone="subdued" aria-hidden>
        {label}
      </Text>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={label}
        style={{ backgroundColor: colors.backgroundLayer1, borderRadius: cornerRadius.large, borderCurve: 'continuous', overflow: 'hidden' }}
      >
        {choices.map((choice, index) => {
          const selected = choice.value === value;
          const disabled = choice.disabledReason !== undefined;
          const detail = disabled ? choice.disabledReason : choice.description;
          return (
            <View key={choice.value}>
              {index > 0 ? <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.gray[300], marginLeft: spacing[300] }} /> : null}
              <Pressable
                accessibilityRole="radio"
                accessibilityState={{ checked: selected, disabled }}
                accessibilityLabel={choice.label}
                accessibilityHint={detail}
                disabled={disabled}
                onPress={() => onChange(choice.value)}
                style={({ pressed }) => ({
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: spacing[300],
                  minHeight: theme.minTouchTarget,
                  paddingVertical: spacing[200],
                  paddingHorizontal: spacing[300],
                  backgroundColor: pressed ? colors.gray[200] : 'transparent',
                })}
              >
                {/* Spectrum 2's radio: selected, the ring fills in around a small dot. */}
                <View
                  style={{
                    width: theme.controlSize.medium,
                    height: theme.controlSize.medium,
                    borderRadius: theme.controlSize.medium / 2,
                    borderWidth: selected ? (theme.controlSize.medium - theme.radioSelectionIndicator) / 2 : theme.borderWidth[200],
                    borderColor: disabled ? colors.disabledContent : selected ? colors.neutralContent : colors.borderStrong,
                  }}
                />
                <View style={{ flex: 1, gap: spacing[50] }}>
                  <Text variant="ui" tone={disabled ? 'disabled' : 'default'} style={disabled ? undefined : { color: colors.neutralContent }}>
                    {choice.label}
                  </Text>
                  {detail !== undefined ? <Text variant="meta">{detail}</Text> : null}
                </View>
              </Pressable>
            </View>
          );
        })}
      </View>
    </View>
  );
}
