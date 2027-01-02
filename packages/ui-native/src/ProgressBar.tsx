import { useMemo, useState } from 'react';
import { Animated, I18nManager, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { BarFill, BarFrame } from './Bar';
import { EASE_IN_OUT, useAnimationLoop, useReduceMotion } from './motion';
import {
  INDETERMINATE_CYCLE_MS,
  INDETERMINATE_SEGMENT,
  PULSE_CYCLE_MS,
  indeterminateBarTravel,
  indeterminateMotion,
  progressAccessibility,
  progressBarColors,
  progressBarThickness,
  pulseKeyframes,
  resolveProgress,
  type ProgressBarSize,
  type ProgressStaticColor,
} from './progressModel';
import { useTheme } from './theme';

export interface ProgressBarProps {
  /** What's happening, shown above the bar and named to screen readers: "Uploading photo". */
  label: string;
  /** How far along it is. Leave it out while that isn't known: the bar is then indeterminate. */
  value?: number;
  /** Defaults to 0. */
  minValue?: number;
  /** Defaults to 100. */
  maxValue?: number;
  /** Defaults to true without a `value`. */
  isIndeterminate?: boolean;
  /**
   * The value in words, beside the label and to screen readers: "3 of 8 photos". Defaults to the
   * percentage. Not shown while indeterminate (as in S2), but still read out.
   */
  valueLabel?: string;
  /** The bar's thickness, 4 to 10px, as Meter's. Defaults to M (6px). */
  size?: ProgressBarSize;
  /** White or black over a photo or a coloured surface, as S2's `staticColor`. */
  staticColor?: ProgressStaticColor;
  style?: StyleProp<ViewStyle>;
}

const PULSE = pulseKeyframes();

/**
 * Spectrum 2's ProgressBar (S2 1.9.0 `ProgressBar.tsx`): the progress of a system operation, such as
 * an upload ("Uploading photo", "40%"). The label and the value sit above a rounded track like
 * Meter's, filled with the accent from the start edge. Without a value it's indeterminate: a segment
 * slides along the track once a second; with Reduce Motion it stays in the middle and fades slowly in
 * and out. Screen readers hear one progress bar named by the label, with the value in words. For an
 * amount rather than progress, use Meter.
 */
export function ProgressBar({ label, value, minValue, maxValue, isIndeterminate, valueLabel, size = 'M', staticColor, style }: ProgressBarProps) {
  const theme = useTheme();
  const progress = resolveProgress({ value, minValue, maxValue, isIndeterminate, valueLabel });
  const { track, fill, text } = progressBarColors(theme.colors, staticColor);
  const thickness = progressBarThickness(size);
  return (
    <BarFrame
      accessibility={progressAccessibility(label, progress)}
      label={label}
      valueText={progress.isIndeterminate ? undefined : progress.valueText}
      textColor={text}
      thickness={thickness}
      trackColor={track}
      style={style}
    >
      {progress.isIndeterminate ? (
        <IndeterminateFill color={fill} thickness={thickness} />
      ) : (
        <BarFill fraction={progress.fraction} color={fill} thickness={thickness} />
      )}
    </BarFrame>
  );
}

/**
 * S2's sliding segment, on the native driver. It's laid out left to right whatever the language, and
 * slides the other way right to left, as S2's keyframes do.
 */
function IndeterminateFill({ color, thickness }: { color: string; thickness: number }) {
  const motion = indeterminateMotion(useReduceMotion());
  const [width, setWidth] = useState(0);
  const slide = useAnimationLoop(INDETERMINATE_CYCLE_MS, motion === 'move' && width > 0, EASE_IN_OUT);
  const pulse = useAnimationLoop(PULSE_CYCLE_MS, motion === 'pulse');
  const travel = indeterminateBarTravel(width, I18nManager.isRTL);
  const translateX = useMemo(
    () => (motion === 'move' ? slide.interpolate({ inputRange: [0, 1], outputRange: [travel.from, travel.to] }) : travel.still),
    [motion, slide, travel.from, travel.to, travel.still],
  );
  const opacity = useMemo(
    () => (motion === 'pulse' ? pulse.interpolate({ inputRange: [...PULSE.input], outputRange: [...PULSE.opacity] }) : 1),
    [motion, pulse],
  );
  return (
    <View style={[StyleSheet.absoluteFill, { direction: 'ltr' }]} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <Animated.View
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: 0,
          width: width * INDETERMINATE_SEGMENT,
          borderRadius: thickness / 2,
          backgroundColor: color,
          opacity,
          transform: [{ translateX }],
        }}
      />
    </View>
  );
}
