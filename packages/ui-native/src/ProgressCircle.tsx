import { useMemo } from 'react';
import { Animated, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { useAnimationLoop, useReduceMotion } from './motion';
import {
  DEFAULT_PROGRESS_LABEL,
  INDETERMINATE_CYCLE_MS,
  MIN_ARC,
  PULSE_CYCLE_MS,
  STILL_ARC,
  arcDash,
  indeterminateKeyframes,
  indeterminateMotion,
  progressAccessibility,
  progressCircleColors,
  progressCircleMetrics,
  progressCircleSize,
  pulseKeyframes,
  resolveProgress,
  splitAlpha,
  type LegacyProgressCircleSize,
  type ProgressCircleMetrics,
  type ProgressCircleSize,
  type ProgressStaticColor,
} from './progressModel';
import { useTheme } from './theme';

export interface ProgressCircleProps {
  /** What's loading, for screen readers: "Loading people". Defaults to "Loading…". */
  label?: string;
  /**
   * S (20px) inside a row or a control, M (40px, the default) in a region, L (80px) for a whole
   * screen. `small` and `large`, the platform spinner's sizes, still work: they're S and M.
   */
  size?: ProgressCircleSize | LegacyProgressCircleSize;
  /** How far along it is, for progress that's known (an upload). Leave it out while it isn't. */
  value?: number;
  /** Defaults to 0. */
  minValue?: number;
  /** Defaults to 100. */
  maxValue?: number;
  /** Defaults to true without a `value`. */
  isIndeterminate?: boolean;
  /** The value in words for screen readers ("3 of 8 photos"); defaults to the percentage. */
  valueLabel?: string;
  /** White or black over a photo or a coloured surface, as S2's `staticColor`. */
  staticColor?: ProgressStaticColor;
  style?: StyleProp<ViewStyle>;
}

const KEYFRAMES = indeterminateKeyframes();
const PULSE = pulseKeyframes();

/**
 * Spectrum 2's ProgressCircle (S2 1.9.0 `ProgressCircle.tsx`): a blue arc on a gray track, for short
 * or unknown waits in a region, or an upload's progress. Without a value it's indeterminate: the arc
 * turns once a second while it grows from a quarter of the circle to most of it and back. With
 * Reduce Motion it stops turning and fades slowly in and out instead. Screen readers hear one
 * progress bar named by the label, with the value when there is one.
 */
export function ProgressCircle({
  label = DEFAULT_PROGRESS_LABEL,
  size = 'M',
  value,
  minValue,
  maxValue,
  isIndeterminate,
  valueLabel,
  staticColor,
  style,
}: ProgressCircleProps) {
  const theme = useTheme();
  const metrics = progressCircleMetrics(progressCircleSize(size));
  const progress = resolveProgress({ value, minValue, maxValue, isIndeterminate, valueLabel });
  const { track, fill } = progressCircleColors(theme.colors, staticColor);
  const { diameter } = metrics;
  return (
    <View {...progressAccessibility(label, progress)} style={[{ width: diameter, height: diameter }, style]}>
      <Ring metrics={metrics} color={track} />
      {progress.isIndeterminate ? (
        <Indeterminate metrics={metrics} color={fill} />
      ) : (
        <Arc metrics={metrics} color={fill} fraction={progress.fraction} />
      )}
    </View>
  );
}

/** The whole circle: the track. */
function Ring({ metrics, color }: { metrics: ProgressCircleMetrics; color: string }) {
  const { diameter, radius, strokeWidth } = metrics;
  const centre = diameter / 2;
  return (
    <Svg width={diameter} height={diameter} style={StyleSheet.absoluteFill}>
      <Circle cx={centre} cy={centre} r={radius} stroke={color} strokeWidth={strokeWidth} fill="none" />
    </Svg>
  );
}

/** `fraction` of the circle from 12 o'clock, clockwise, with round ends. */
function Arc({ metrics, color, fraction }: { metrics: ProgressCircleMetrics; color: string; fraction: number }) {
  const { diameter, radius, strokeWidth, circumference } = metrics;
  const dash = arcDash(fraction, circumference);
  if (dash === null) return null;
  const centre = diameter / 2;
  return (
    <Svg width={diameter} height={diameter} style={StyleSheet.absoluteFill}>
      <Circle
        cx={centre}
        cy={centre}
        r={radius}
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeDasharray={[...dash.strokeDasharray]}
        strokeDashoffset={dash.strokeDashoffset}
        fill="none"
        transform={`rotate(-90 ${centre} ${centre})`}
      />
    </Svg>
  );
}

function Indeterminate({ metrics, color }: { metrics: ProgressCircleMetrics; color: string }) {
  const reduceMotion = useReduceMotion();
  return indeterminateMotion(reduceMotion) === 'move' ? <TurningArc metrics={metrics} color={color} /> : <PulsingArc metrics={metrics} color={color} />;
}

/**
 * S2's turning, growing arc, on the native driver. The driver can turn views but can't change a
 * dash, so the arc is a few quarter arcs, each turned by its own amount read off S2's keyframes;
 * together they make one arc from the tail to the head. They're drawn opaque and faded as one layer,
 * so a translucent static colour doesn't darken where they overlap.
 */
function TurningArc({ metrics, color }: { metrics: ProgressCircleMetrics; color: string }) {
  const cycle = useAnimationLoop(INDETERMINATE_CYCLE_MS);
  const turns = useMemo(
    () => KEYFRAMES.arcDegrees.map((degrees) => cycle.interpolate({ inputRange: [...KEYFRAMES.input], outputRange: degrees.map((d) => `${d}deg`) })),
    [cycle],
  );
  const layer = splitAlpha(color);
  return (
    <View needsOffscreenAlphaCompositing={layer.opacity < 1} style={[StyleSheet.absoluteFill, { opacity: layer.opacity }]}>
      {turns.map((rotate, index) => (
        <Animated.View key={index} style={[StyleSheet.absoluteFill, { transform: [{ rotate }] }]}>
          <Arc metrics={metrics} color={layer.color} fraction={MIN_ARC} />
        </Animated.View>
      ))}
    </View>
  );
}

/** With Reduce Motion: a still quarter arc that fades to 40% and back every 2 seconds. */
function PulsingArc({ metrics, color }: { metrics: ProgressCircleMetrics; color: string }) {
  const cycle = useAnimationLoop(PULSE_CYCLE_MS);
  const opacity = useMemo(() => cycle.interpolate({ inputRange: [...PULSE.input], outputRange: [...PULSE.opacity] }), [cycle]);
  return (
    <Animated.View style={[StyleSheet.absoluteFill, { opacity, transform: [{ rotate: `${STILL_ARC.degrees}deg` }] }]}>
      <Arc metrics={metrics} color={color} fraction={STILL_ARC.fraction} />
    </Animated.View>
  );
}
