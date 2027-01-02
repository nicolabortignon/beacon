// What Meter and ProgressBar share, as S2's bar-utils: the label and value above a rounded track.

import type { ReactNode } from 'react';
import { View, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';
import { Text } from './Text';
import { useTheme } from './theme';

export interface BarFrameProps {
  label: string;
  /** Beside the label, at the end; left out for progress that isn't known, as in S2. */
  valueText?: string;
  textColor: string;
  thickness: number;
  trackColor: string;
  /** Makes the whole bar one element for screen readers. */
  accessibility: Pick<ViewProps, 'accessible' | 'accessibilityRole' | 'accessibilityLabel' | 'accessibilityState' | 'accessibilityValue'>;
  style?: StyleProp<ViewStyle>;
  /** The fill, inside the track, which clips it to its rounded ends. */
  children?: ReactNode;
}

/** S2's bar layout: 48 to 768px wide, the label and the value 4px above a fully rounded track. */
export function BarFrame({ label, valueText, textColor, thickness, trackColor, accessibility, style, children }: BarFrameProps) {
  const theme = useTheme();
  return (
    <View {...accessibility} style={[{ alignSelf: 'stretch', minWidth: 48, maxWidth: 768, gap: theme.spacing[100] }, style]}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: theme.spacing[200] }}>
        <Text variant="ui" style={{ flexShrink: 1, color: textColor }}>
          {label}
        </Text>
        {/* A value: Geist Mono 12, as Beacon's type rules have it. */}
        {valueText !== undefined ? (
          <Text variant="meta" style={{ color: textColor }}>
            {valueText}
          </Text>
        ) : null}
      </View>
      <View style={{ height: thickness, borderRadius: thickness / 2, backgroundColor: trackColor, overflow: 'hidden' }}>{children}</View>
    </View>
  );
}

/** A fill from the start edge (the right, right to left) to `fraction` of the track. */
export function BarFill({ fraction, color, thickness }: { fraction: number; color: string; thickness: number }) {
  return <View style={{ width: `${fraction * 100}%`, height: '100%', borderRadius: thickness / 2, backgroundColor: color }} />;
}
