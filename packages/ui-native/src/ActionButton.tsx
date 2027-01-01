import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import { focusRingStyle, useFocusRing } from './focusRing';
import { useTheme } from './theme';

export interface ActionButtonProps extends Omit<PressableProps, 'children' | 'style'> {
  /** Accessible name. Required: the button shows only an icon. */
  label: string;
  /** The icon. */
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}

/** Spectrum 2 style quiet action button with only an icon, at the platform's touch target size, with S2's keyboard focus ring. */
export function ActionButton({ label, children, style, onFocus, onBlur, onPressIn, onPressOut, onKeyDown, onKeyUp, ...props }: ActionButtonProps) {
  const theme = useTheme();
  const size = theme.minTouchTarget;
  const { focusVisible, focusProps } = useFocusRing({ onFocus, onBlur, onPressIn, onPressOut, onKeyDown, onKeyUp });
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      {...focusProps}
      style={({ pressed }) => [
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: pressed ? theme.colors.gray[200] : 'transparent',
        },
        focusRingStyle(theme.colors, focusVisible),
        style,
      ]}
      {...props}
    >
      {children}
    </Pressable>
  );
}

export interface ProgressCircleProps {
  /** Read by screen readers, e.g. "Loading people". */
  label?: string;
  size?: 'small' | 'large';
}

/** Indeterminate progress in a neutral colour. */
export function ProgressCircle({ label = 'Loading', size = 'small' }: ProgressCircleProps) {
  const { colors } = useTheme();
  return <ActivityIndicator accessibilityLabel={label} accessibilityRole="progressbar" color={colors.neutralSubduedContent} size={size} />;
}
