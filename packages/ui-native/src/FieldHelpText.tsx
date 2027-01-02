import { useEffect, useRef } from 'react';
import { AccessibilityInfo, View } from 'react-native';
import { fieldHelpColor, type FieldHelp } from './fieldModel';
import { Glyph } from './Glyph';
import { Text } from './Text';
import { useTheme } from './theme';

export interface FieldHelpTextProps {
  /** From `fieldHelp`: the description, or the error message. Nothing is drawn for null. */
  help: FieldHelp | null;
  disabled?: boolean;
  /** Hides it from screen readers, when the field already reads it out (a text field's hint). */
  hidden?: boolean;
}

/**
 * S2's `HelpText` under a field, in Geist Mono: the description in `neutral-subdued`, or the error
 * message in negative after S2's alert icon, so the error doesn't rely on colour alone. Both take
 * the disabled colour when the field is disabled.
 */
export function FieldHelpText({ help, disabled = false, hidden = false }: FieldHelpTextProps) {
  const theme = useTheme();
  if (help === null) return null;
  const color = fieldHelpColor(theme.colors, { invalid: help.invalid, disabled });
  const lineHeight = theme.type.meta.lineHeight;
  return (
    <View
      aria-hidden={hidden}
      style={{ flexDirection: 'row', alignItems: 'flex-start', gap: theme.spacing[75] }}
    >
      {/* The icon is as tall as a line of text, so it sits on the first line when the message wraps. */}
      {help.invalid ? <Glyph name="alert" color={color} size={lineHeight} /> : null}
      <Text variant="meta" style={{ flex: 1, color }}>
        {help.text}
      </Text>
    </View>
  );
}

/**
 * Reads out each new error message once. Screen readers don't read text that appears later on their
 * own; queued, so VoiceOver doesn't cut it off right after the button press that caused it.
 */
export function useAnnouncedError(errorMessage: string | null | undefined): void {
  const announced = useRef<string | undefined>(undefined);
  useEffect(() => {
    const message = errorMessage === null || errorMessage === undefined || errorMessage.trim() === '' ? undefined : errorMessage;
    if (message !== undefined && message !== announced.current) AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });
    announced.current = message;
  }, [errorMessage]);
}
