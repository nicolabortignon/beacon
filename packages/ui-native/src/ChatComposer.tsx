import { useCallback, useRef, useState, type ComponentRef, type ReactNode, type Ref } from 'react';
import { Pressable, StyleSheet, TextInput, View, type StyleProp, type ViewStyle } from 'react-native';
import {
  COMPOSER_PLACEHOLDER,
  SEND_LABEL,
  canSend,
  charactersLeftText,
  composerInputHeights,
  createTypingThrottle,
  sendButtonColors,
  textToSend,
} from './chatComposerModel';
import { focusRingStyle, useFocusRing } from './focusRing';
import { Glyph } from './Glyph';
import { Text } from './Text';
import { useTheme } from './theme';

export interface ChatComposerProps {
  /** The field's accessible name, naming the conversation, e.g. "Message Design team". */
  accessibilityLabel: string;
  /**
   * Receives the text, trimmed (`''` for attachments sent without text). The field then clears, and
   * keeps focus when there was text.
   */
  onSend: (text: string) => void;
  /** Called while the text changes, at most once every 3 seconds. */
  onTyping?: () => void;
  /** The most characters a message can have; "N characters left" shows in the last 10%. */
  maxLength?: number;
  isDisabled?: boolean;
  /** Why the composer is disabled, shown under it, e.g. "You can’t reply to this conversation." */
  disabledReason?: string;
  /** Before the field, at its foot: an action such as the app's attach button (the platform's 44pt target). */
  leadingAction?: ReactNode;
  /** Above the field: what goes with the message, such as the app's attachment tray. */
  attachments?: ReactNode;
  /** Attachments are ready to go: Send is on with an empty field, and `onSend` then receives `''`. */
  hasAttachments?: boolean;
  /**
   * Why Send must wait although there's something to send, e.g. "1 of 2 still uploading…": Send is
   * off until it's cleared, and says why to screen readers. The field stays editable.
   */
  sendBlockedReason?: string;
  /**
   * The bar's style. It doesn't know about the home indicator: pad its bottom by the safe area inset
   * while the keyboard is down.
   */
  style?: StyleProp<ViewStyle>;
  ref?: Ref<ComponentRef<typeof TextInput>>;
}

/**
 * The bar under a conversation: a field that grows to about 6 lines and then scrolls, and Send, the
 * view's one accent element. The return key starts a new line; only the button sends. With a keyboard,
 * the field and Send draw S2's focus ring. An app can put an action before the field (attaching) and
 * what goes with the message above it (the attachments), which lets Send go without text.
 */
export function ChatComposer({
  accessibilityLabel,
  onSend,
  onTyping,
  maxLength,
  isDisabled = false,
  disabledReason,
  leadingAction,
  attachments,
  hasAttachments = false,
  sendBlockedReason,
  style,
  ref,
}: ChatComposerProps) {
  const theme = useTheme();
  const { colors, spacing } = theme;
  const [text, setText] = useState('');
  const [focused, setFocused] = useState(false);
  const field = useFocusRing({ textInput: true, onFocus: () => setFocused(true), onBlur: () => setFocused(false) });
  const sendButton = useFocusRing();
  const [typingThrottle] = useState(() => createTypingThrottle());
  const input = useRef<ComponentRef<typeof TextInput> | null>(null);

  const setInput = useCallback(
    (node: ComponentRef<typeof TextInput> | null) => {
      input.current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref !== null && ref !== undefined) ref.current = node;
    },
    [ref],
  );

  const blockedReason = sendBlockedReason !== undefined && sendBlockedReason.trim() !== '' ? sendBlockedReason : null;
  const sendable = canSend(text, isDisabled, { hasAttachments, isBlocked: blockedReason !== null });
  const reason = isDisabled && disabledReason !== undefined && disabledReason.trim() !== '' ? disabledReason : null;
  const helper = reason ?? charactersLeftText(text.length, maxLength);

  const send = () => {
    const body = textToSend(text, hasAttachments);
    if (body === null || !sendable) return;
    onSend(body);
    setText('');
    // Clearing the native field too stops iOS putting back a word that autocorrect was holding.
    input.current?.clear();
    // Only attachments: the keyboard wasn't needed, so it doesn't come up.
    if (body !== '') input.current?.focus();
  };

  const textStyle = theme.textStyle('bodySm');
  const lineHeight = textStyle.lineHeight ?? textStyle.fontSize ?? 17;
  const { paddingVertical, minHeight, maxHeight } = composerInputHeights({
    lineHeight,
    minPaddingVertical: spacing[100],
    minTouchTarget: theme.minTouchTarget,
  });

  let borderColor: string = colors.border;
  if (isDisabled) borderColor = colors.disabledBorder;
  else if (focused) borderColor = colors.borderStrong;

  return (
    <View
      style={[
        {
          gap: spacing[75],
          paddingHorizontal: spacing[300],
          paddingVertical: spacing[100],
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: colors.gray[300],
          backgroundColor: colors.backgroundLayer1,
        },
        style,
      ]}
    >
      {attachments}
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: spacing[100] }}>
        {leadingAction}
        <TextInput
          ref={setInput}
          value={text}
          onChangeText={(next) => {
            setText(next);
            if (onTyping !== undefined && typingThrottle.shouldNotify(Date.now())) onTyping();
          }}
          multiline
          submitBehavior="newline"
          editable={!isDisabled}
          maxLength={maxLength}
          placeholder={COMPOSER_PLACEHOLDER}
          placeholderTextColor={isDisabled ? colors.disabledContent : colors.detailText}
          // Selection is grey, never the accent: Send is the view's one accent element.
          selectionColor={colors.neutralContent}
          keyboardAppearance={theme.colorScheme}
          accessibilityLabel={accessibilityLabel}
          // The visible reason or count is hidden from screen readers; the field says it instead.
          accessibilityHint={helper ?? undefined}
          accessibilityState={{ disabled: isDisabled }}
          {...field.focusProps}
          textAlignVertical="top"
          style={[
            textStyle,
            {
              flex: 1,
              minHeight,
              maxHeight,
              paddingHorizontal: spacing[300],
              paddingTop: paddingVertical,
              paddingBottom: paddingVertical,
              borderWidth: theme.borderWidth[200],
              borderColor,
              borderRadius: theme.cornerRadius.extraLarge,
              borderCurve: 'continuous',
              backgroundColor: isDisabled ? colors.disabledBackground : colors.backgroundBase,
              color: isDisabled ? colors.disabledContent : colors.bodyText,
            },
            focusRingStyle(colors, field.focusVisible),
          ]}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={SEND_LABEL}
          accessibilityHint={!isDisabled && blockedReason !== null ? blockedReason : undefined}
          accessibilityState={{ disabled: !sendable }}
          disabled={!sendable}
          onPress={send}
          {...sendButton.focusProps}
          style={({ pressed }) => [
            {
              width: theme.minTouchTarget,
              height: theme.minTouchTarget,
              borderRadius: theme.minTouchTarget / 2,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: sendButtonColors(colors, { pressed, disabled: !sendable }).background,
            },
            focusRingStyle(colors, sendButton.focusVisible),
          ]}
        >
          {({ pressed }) => <Glyph name="send" color={sendButtonColors(colors, { pressed, disabled: !sendable }).icon} />}
        </Pressable>
      </View>
      {helper !== null ? (
        <Text variant="meta" aria-hidden style={{ paddingHorizontal: spacing[300] }}>
          {helper}
        </Text>
      ) : null}
    </View>
  );
}
