import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text as NativeText,
  View,
  type LayoutRectangle,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useTheme, type Theme } from './theme';

export type ButtonVariant = 'accent' | 'primary' | 'secondary' | 'negative';
export type ButtonFillStyle = 'fill' | 'outline';

export interface ButtonProps extends Omit<PressableProps, 'children' | 'style'> {
  /** The label: a verb, in sentence case, without a full stop. */
  children: string;
  /** `accent` is the one high-emphasis action on a screen; most buttons are `primary` or `secondary`. */
  variant?: ButtonVariant;
  fillStyle?: ButtonFillStyle;
  /** Ignores presses and, after a second, shows a spinner in place of the label. */
  isPending?: boolean;
  style?: StyleProp<ViewStyle>;
}

interface ButtonColors {
  background: string;
  border: string;
  label: string;
}

function buttonColors(theme: Theme, variant: ButtonVariant, fillStyle: ButtonFillStyle, pressed: boolean, disabled: boolean): ButtonColors {
  const c = theme.colors;
  if (disabled) {
    return fillStyle === 'fill'
      ? { background: c.disabledBackground, border: c.disabledBackground, label: c.disabledContent }
      : { background: 'transparent', border: c.disabledBorder, label: c.disabledContent };
  }
  if (fillStyle === 'fill') {
    switch (variant) {
      case 'accent': {
        const background = pressed ? c.accentBackgroundDown : c.accentBackground;
        return { background, border: background, label: c.staticWhite };
      }
      case 'negative': {
        const background = pressed ? c.negativeBackgroundDown : c.negativeBackground;
        return { background, border: background, label: c.staticWhite };
      }
      case 'primary': {
        const background = pressed ? c.neutralBackgroundDown : c.neutralBackground;
        return { background, border: background, label: c.gray[25] };
      }
      case 'secondary': {
        const background = pressed ? c.gray[200] : c.gray[100];
        return { background, border: background, label: c.neutralContent };
      }
    }
  }
  switch (variant) {
    case 'accent':
      return { background: pressed ? c.accentSubtleBackground : 'transparent', border: c.accentBackground, label: c.accentContent };
    case 'negative':
      return { background: pressed ? c.negativeSubtleBackground : 'transparent', border: c.negativeBackground, label: c.negativeContent };
    case 'primary':
      return { background: pressed ? c.gray[100] : 'transparent', border: pressed ? c.neutralBackgroundDown : c.neutralBackground, label: c.neutralContent };
    case 'secondary':
      return { background: pressed ? c.gray[100] : 'transparent', border: pressed ? c.gray[400] : c.gray[300], label: c.neutralContent };
  }
}

/** Spectrum's "pressed-in" effect: a 2px push away from the viewer, as a scale factor. */
function pressInScale(layout: LayoutRectangle | null): number {
  if (layout === null) return 0.97;
  const depth = Math.max(layout.height, layout.width / 3, 24);
  return depth / (depth + 2);
}

const PENDING_SPINNER_DELAY_MS = 1000;

/** Spectrum 2 style pill button with a platform-sized hit area (44pt iOS, 48dp Android). */
export function Button({
  children,
  variant = 'primary',
  fillStyle = 'fill',
  isPending = false,
  disabled,
  onPress,
  style,
  accessibilityState,
  ...props
}: ButtonProps) {
  const theme = useTheme();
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
      accessibilityRole="button"
      accessibilityLabel={children}
      accessibilityState={{ ...accessibilityState, disabled: isDisabled, busy: isPending }}
      disabled={isDisabled}
      onPress={isPending ? undefined : onPress}
      onLayout={(event) => setLayout(event.nativeEvent.layout)}
      style={({ pressed }) => {
        const active = pressed && !isPending;
        const colors = buttonColors(theme, variant, fillStyle, active, isDisabled);
        return [
          styles.base,
          {
            minHeight: theme.minTouchTarget,
            paddingHorizontal: theme.spacing[400],
            borderWidth: theme.borderWidth[200],
            backgroundColor: colors.background,
            borderColor: colors.border,
            transform: [{ scale: active ? pressInScale(layout) : 1 }],
          },
          style,
        ];
      }}
      {...props}
    >
      {({ pressed }) => {
        const colors = buttonColors(theme, variant, fillStyle, pressed && !isPending, isDisabled);
        return (
          <View>
            <NativeText
              numberOfLines={1}
              style={[theme.textStyle('ui', 700), { color: colors.label, opacity: showSpinner ? 0 : 1 }]}
            >
              {children}
            </NativeText>
            {showSpinner ? <ActivityIndicator color={colors.label} style={StyleSheet.absoluteFill} /> : null}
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
