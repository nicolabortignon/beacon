import { View, type StyleProp, type ViewStyle } from 'react-native';
import { meterAccessibility, meterColors, meterFraction, meterThickness, meterValueText, type MeterSize, type MeterVariant } from './meterModel';
import { Text } from './Text';
import { useTheme } from './theme';

export interface MeterProps {
  /** What it measures, shown above the bar and named to screen readers: "Acknowledged". */
  label: string;
  value: number;
  /** Defaults to 0. */
  minValue?: number;
  /** Defaults to 100. */
  maxValue?: number;
  /** The value in words, beside the label and to screen readers: "12 of 40". Defaults to the percentage. */
  valueLabel?: string;
  /** Informative (the default) unless the amount is good (positive), a warning (notice) or bad (negative). */
  variant?: MeterVariant;
  /** The bar's thickness, 4 to 10px. Defaults to M (6px). */
  size?: MeterSize;
  style?: StyleProp<ViewStyle>;
}

/**
 * Spectrum 2 style meter: how much of something there is, such as how many have acknowledged an
 * announcement ("12 of 40"). The label and the value sit above a rounded bar that fills from the
 * start edge. Screen readers hear it as one element with the label and the value in words. For work
 * in progress, use ProgressCircle instead.
 */
export function Meter({ label, value, minValue = 0, maxValue = 100, valueLabel, variant = 'informative', size = 'M', style }: MeterProps) {
  const theme = useTheme();
  const fraction = meterFraction(value, minValue, maxValue);
  const valueText = meterValueText(fraction, valueLabel);
  const { track, fill } = meterColors(theme.colors, variant);
  const thickness = meterThickness(size);
  const subdued = theme.colors.neutralSubduedContent;
  return (
    <View
      {...meterAccessibility({ label, value, minValue, maxValue, valueText })}
      style={[{ alignSelf: 'stretch', minWidth: 48, maxWidth: 768, gap: theme.spacing[100] }, style]}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: theme.spacing[200] }}>
        <Text variant="ui" style={{ flexShrink: 1, color: subdued }}>
          {label}
        </Text>
        {/* A value: Geist Mono 12, as Beacon's type rules have it. */}
        <Text variant="meta" style={{ color: subdued }}>
          {valueText}
        </Text>
      </View>
      <View style={{ height: thickness, borderRadius: thickness / 2, backgroundColor: track, overflow: 'hidden' }}>
        <View style={{ width: `${fraction * 100}%`, height: '100%', borderRadius: thickness / 2, backgroundColor: fill }} />
      </View>
    </View>
  );
}
