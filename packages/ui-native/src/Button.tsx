import { useEffect, useState, type ComponentRef, type Ref } from 'react';
import {
  Pressable,
  StyleSheet,
  Text as NativeText,
  View,
  type LayoutRectangle,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { buttonColors, pressInScale, type ButtonFillStyle, type ButtonVariant } from './buttonStyle';
import { focusRingStyle, useFocusRing } from './focusRing';
import { ProgressCircle } from './ProgressCircle';
import { useTheme } from './theme';

export interface ButtonProps extends Omit<PressableProps, 'children' | 'style'> {
  /** The label: a verb, in sentence case, without a full stop. */
  children: string;
  /** `accent` is the one high-emphasis action on a screen; most buttons are `primary` or `secondary`. */
  variant?: ButtonVariant;
  fillStyle?: ButtonFillStyle;
  /**
   * Ignores presses and, after a second, shows a progress circle in place of the label, in the
   * disabled colours, as S2's pending button does.
   */
  isPending?: boolean;
  style?: StyleProp<ViewStyle>;
  /** The pressable, for moving screen-reader focus to it (React 19 passes `ref` as a prop). */
  ref?: Ref<ComponentRef<typeof Pressable>>;
}

const PENDING_SPINNER_DELAY_MS = 1000;

/** Spectrum 2 style pill button with a platform-sized hit area (44pt iOS, 48dp Android) and S2's keyboard focus ring. */
export function Button({
  children,
  variant = 'primary',
  fillStyle = 'fill',
  isPending = false,
  disabled,
  onPress,
  style,
  accessibilityState,
  ref,
  onFocus,
  onBlur,
  onPressIn,
  onPressOut,
  onKeyDown,
  onKeyUp,
  ...props
}: ButtonProps) {
  const theme = useTheme();
  const { focusVisible, focusProps } = useFocusRing({ onFocus, onBlur, onPressIn, onPressOut, onKeyDown, onKeyUp });
  const [layout, setLayout] = useState<LayoutRectangle | null>(null);
  const [showSpinner, setShowSpinner] = useState(false);
  const isDisabled = disabled === true;

  useEffect(() => {
    if (!isPending) {
      setShowSpinner(false);
      return;
    }
    const timer = setTimeout(() => setShowSpinner(true), PENDING_SPINNER_DELAY_MS);
    return () => clearTimeout(timer);
  }, [isPending]);

  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={children}
      accessibilityState={{ ...accessibilityState, disabled: isDisabled, busy: isPending }}
      disabled={isDisabled}
      onPress={isPending ? undefined : onPress}
      {...focusProps}
      onLayout={(event) => setLayout(event.nativeEvent.layout)}
      style={({ pressed }) => {
        const active = pressed && !isPending;
        const colors = buttonColors(theme.colors, variant, fillStyle, { pressed: active, disabled: isDisabled || showSpinner });
        return [
          styles.base,
          {
            minHeight: theme.minTouchTarget,
            paddingHorizontal: theme.spacing[400],
            paddingVertical: theme.spacing[100],
            borderWidth: theme.borderWidth[200],
            backgroundColor: colors.background,
            borderColor: colors.border,
            transform: [{ scale: active ? pressInScale(layout) : 1 }],
          },
          focusRingStyle(theme.colors, focusVisible),
          style,
        ];
      }}
      {...props}
    >
      {({ pressed }) => {
        const colors = buttonColors(theme.colors, variant, fillStyle, { pressed: pressed && !isPending, disabled: isDisabled || showSpinner });
        return (
          <View>
            {/* No line limit: labels wrap at large Dynamic Type sizes, as in Spectrum 2. */}
            <NativeText
              style={[theme.textStyle('ui', 700), { color: colors.label, textAlign: 'center', opacity: showSpinner ? 0 : 1 }]}
            >
              {children}
            </NativeText>
            {/* The button already says it's busy, so screen readers skip the circle. */}
            {showSpinner ? (
              <View
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}
              >
                <ProgressCircle size="S" />
              </View>
            ) : null}
          </View>
        );
      }}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'stretch',
    // A pill at any height: React Native clamps the radius to half the shorter side.
    borderRadius: 9999,
    borderCurve: 'continuous',
  },
});
