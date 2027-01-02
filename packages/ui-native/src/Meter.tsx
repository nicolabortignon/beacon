import type { StyleProp, ViewStyle } from 'react-native';
import { BarFill, BarFrame } from './Bar';
import { meterAccessibility, meterColors, meterFraction, meterThickness, meterValueText, type MeterSize, type MeterVariant } from './meterModel';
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
 * in progress, use ProgressBar or ProgressCircle instead.
 */
export function Meter({ label, value, minValue = 0, maxValue = 100, valueLabel, variant = 'informative', size = 'M', style }: MeterProps) {
  const theme = useTheme();
  const fraction = meterFraction(value, minValue, maxValue);
  const valueText = meterValueText(fraction, valueLabel);
  const { track, fill } = meterColors(theme.colors, variant);
  const thickness = meterThickness(size);
  return (
    <BarFrame
      accessibility={meterAccessibility({ label, value, minValue, maxValue, valueText })}
      label={label}
      valueText={valueText}
      textColor={theme.colors.neutralSubduedContent}
      thickness={thickness}
      trackColor={track}
      style={style}
    >
      <BarFill fraction={fraction} color={fill} thickness={thickness} />
    </BarFrame>
  );
}
