import { useEffect, type ReactNode } from 'react';
import { AccessibilityInfo, View, type StyleProp, type ViewStyle } from 'react-native';
import { combinedLabel, statusColors, type StatusVariant } from './componentModel';
import { Glyph, type GlyphName } from './Glyph';
import { Text } from './Text';
import { useTheme } from './theme';

export interface InlineAlertProps {
  variant?: StatusVariant;
  /** What happened, in a few words. */
  title: string;
  /** How to fix it or what happens next. */
  children?: string;
  /** Read out by screen readers when it appears or its text changes (queued). Default true. */
  announce?: boolean;
  /** Changing it reads the alert out again, e.g. when the same error happens twice in a row. */
  announceKey?: string | number;
  /** At most one action, such as "Try again", shown under the text. */
  action?: ReactNode;
  style?: StyleProp<ViewStyle>;
}

const GLYPHS: Record<StatusVariant, GlyphName | null> = {
  neutral: null,
  informative: 'info',
  positive: 'checkCircle',
  notice: 'alert',
  negative: 'alert',
};

/** Spectrum 2 style inline alert: a bordered message about the current view. */
export function InlineAlert({ variant = 'neutral', title, children, announce = true, announceKey, action, style }: InlineAlertProps) {
  const theme = useTheme();
  const { visual } = statusColors(theme.colors, variant);
  const glyph = GLYPHS[variant];
  const message = combinedLabel([title, children]);

  // Text that appears on its own isn't read out, so announce it; queued, so VoiceOver finishes
  // reading the button press that caused it.
  useEffect(() => {
    if (announce) AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });
  }, [announce, message, announceKey]);

  return (
    <View
      style={[
        {
          gap: theme.spacing[200],
          padding: theme.spacing[300],
          borderWidth: theme.borderWidth[200],
          borderColor: visual,
          borderRadius: theme.cornerRadius.large,
          borderCurve: 'continuous',
          backgroundColor: theme.colors.backgroundBase,
        },
        style,
      ]}
    >
      {/* The text is one element for screen readers; the action stays separately reachable. */}
      <View accessible accessibilityRole="alert" accessibilityLabel={message} style={{ gap: theme.spacing[100] }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: theme.spacing[200] }}>
          <Text variant="titleSm" style={{ flex: 1 }}>
            {title}
          </Text>
          {glyph !== null ? <Glyph name={glyph} color={visual} size={22} /> : null}
        </View>
        {children !== undefined && children !== '' ? <Text>{children}</Text> : null}
      </View>
      {action !== undefined ? <View style={{ alignItems: 'flex-start' }}>{action}</View> : null}
    </View>
  );
}
