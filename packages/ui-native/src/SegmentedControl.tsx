import { Platform, Pressable, Text as NativeText, View, type StyleProp, type ViewStyle } from 'react-native';
import { segmentColors, segmentPosition, segmentTrackColor } from './segmentedControlModel';
import { useTheme } from './theme';

export interface SegmentedControlOption<T extends string> {
  value: T;
  /** A word or two, in sentence case, e.g. "Discover". */
  label: string;
  /** What screen readers say, when the label isn't words (an emoji and a count, say). Defaults to the label. */
  accessibilityLabel?: string;
  /** What choosing the segment shows, e.g. "Shows groups you can join". */
  accessibilityHint?: string;
}

export interface SegmentedControlProps<T extends string> {
  /** Accessible name of the whole control, e.g. "Show groups". */
  label: string;
  options: readonly SegmentedControlOption<T>[];
  value: T;
  onChange: (value: T) => void;
  style?: StyleProp<ViewStyle>;
}

// React Native gives the `tab` role no trait on iOS, so VoiceOver would read segments as plain
// text. There they are buttons that say "tab, 1 of 2" after their name, as React Navigation's tab
// bar does; Android has a real tab role.
const IOS = Platform.OS === 'ios';

/**
 * Spectrum 2 style segmented control, for switching between views of the same content ("Yours" and
 * "Discover"). Segments share the width equally and are at least the platform's touch target tall;
 * labels wrap at large text sizes rather than truncating. Selection is neutral, never the accent.
 */
export function SegmentedControl<T extends string>({ label, options, value, onChange, style }: SegmentedControlProps<T>) {
  const theme = useTheme();
  const { colors, spacing } = theme;
  // One radius for the track and the segments: the selected segment's border sits flush with the track.
  const radius = theme.cornerRadius.large;

  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={label}
      style={[
        {
          flexDirection: 'row',
          gap: spacing[75],
          borderRadius: radius,
          borderCurve: 'continuous',
          backgroundColor: segmentTrackColor(colors),
        },
        style,
      ]}
    >
      {options.map((option, index) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole={IOS ? 'button' : 'tab'}
            accessibilityLabel={option.accessibilityLabel ?? option.label}
            accessibilityValue={IOS ? { text: segmentPosition(index, options.length) } : undefined}
            accessibilityHint={option.accessibilityHint}
            accessibilityState={{ selected }}
            // The selected segment's view is already showing, so pressing it does nothing.
            onPress={selected ? undefined : () => onChange(option.value)}
            style={({ pressed }) => {
              const segment = segmentColors(colors, { selected, pressed });
              return {
                // flex: 1 has a zero basis, so the segments are equally wide whatever their labels.
                flex: 1,
                minHeight: theme.minTouchTarget,
                alignItems: 'center',
                justifyContent: 'center',
                paddingHorizontal: spacing[200],
                paddingVertical: spacing[75],
                borderRadius: radius,
                borderCurve: 'continuous',
                // Every segment has the border, transparent unless selected, so selecting one doesn't move its label.
                borderWidth: theme.borderWidth[200],
                borderColor: segment.border,
                backgroundColor: segment.background,
              };
            }}
          >
            {({ pressed }) => (
              // No line limit: labels wrap at large Dynamic Type sizes.
              <NativeText style={[theme.textStyle('ui', 500), { color: segmentColors(colors, { selected, pressed }).label, textAlign: 'center' }]}>
                {option.label}
              </NativeText>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}
