import { useCallback, useEffect, useRef, useState, type ComponentRef, type ReactNode, type Ref } from 'react';
import { Pressable, StyleSheet, TextInput, View, type StyleProp, type ViewStyle } from 'react-native';
import { ActionButton } from './ActionButton';
import { Button } from './Button';
import {
  CANCEL_LABEL,
  CANCEL_REPLY_LABEL,
  COMPOSER_PLACEHOLDER,
  EDITING_TEXT,
  SAVE_LABEL,
  SEND_LABEL,
  canSave,
  canSend,
  charactersLeftText,
  composerDraft,
  composerInputHeights,
  createTypingSignals,
  editHasChanges,
  replyingToText,
  sendButtonColors,
  textToSend,
  type ComposerDraft,
} from './chatComposerModel';
import { quoteColors } from './chatThreadModel';
import { focusRingStyle, useFocusRing } from './focusRing';
import { Glyph } from './Glyph';
import { Text } from './Text';
import { useTheme } from './theme';

/** The message a reply answers, for the bar above the field. */
export interface ChatComposerReply {
  /** The quoted message's id: the field takes focus each time it changes. */
  key: string;
  /** Who wrote it: "Replying to Ada Lovelace". */
  authorName: string;
  /** What it said, in plain text, on one line under that; left out or null for none. */
  text?: string | null;
  /** "Cancel reply": the app stops replying (and passes no `reply`). */
  onCancel: () => void;
}

/** The message being edited, for edit mode. */
export interface ChatComposerEdit {
  /** The message's id: its text goes in the field each time this changes. */
  key: string;
  /** Its text as it is, put in the field to edit (plain text or Beacon Markdown, as the app sends it). */
  text: string;
  /** It has attachments, so Save works with an empty field. */
  allowEmpty?: boolean;
  /** The edit is on its way: Save shows it's pending and ignores presses. */
  isSaving?: boolean;
  /** Save: receives the text, trimmed. The app ends edit mode (passes no `edit`) once it's saved. */
  onSave: (text: string) => void;
  /**
   * Cancel: told whether the text was changed, so the app can ask before discarding it ("Discard
   * changes?"). The app ends edit mode (passes no `edit`).
   */
  onCancel: (hasChanges: boolean) => void;
}

export interface ChatComposerProps {
  /** The field's accessible name, naming the conversation, e.g. "Message Design team". */
  accessibilityLabel: string;
  /**
   * Receives the text, trimmed (`''` for attachments sent without text). The field then clears, and
   * keeps focus when there was text.
   */
  onSend: (text: string) => void;
  /**
   * Called while the person writes a new message, at most once every 3 seconds (the server's
   * `typingSignalMs`): never for an empty field (only spaces and line breaks), nor while editing one.
   */
  onTyping?: () => void;
  /**
   * Called once they stop, after `onTyping`: the field emptied, the message sent, a message put in
   * the field to edit, or the composer disabled or gone. Never without an `onTyping` before it, so
   * opening and leaving a conversation tells nobody anything. (Leaving the screen without the
   * composer going, or the app going to the background, are the app's to say.)
   */
  onTypingStop?: () => void;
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
   * Replying to a message: a bar above the field says "Replying to Ada Lovelace" with what it said,
   * and "Cancel reply" closes it. The app sends the reply when `onSend` is called.
   */
  reply?: ChatComposerReply | null;
  /**
   * Editing one of the reader's messages: the bar says "Editing message" with Cancel and Save (the
   * view's accent element while it shows), the field holds the message's text, and Send, the leading
   * action and the attachments make way. What was being written comes back once the edit ends.
   */
  edit?: ChatComposerEdit | null;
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
 *
 * Replying shows a bar above the field (S2 `Text` with an icon `ActionButton`, "Cancel reply"): the
 * quote's rule, "Replying to Ada Lovelace" and the quoted text on one line, read as one element.
 * Editing swaps Send for the edit bar's "Cancel" and "Save" `Button`s, with the message's text in the
 * field. Either mode moves focus to the field, and the field's hint says which mode it's in.
 *
 * Typing (Betelgeuse): `onTyping` while a new message is written (at most every 3 seconds, never for
 * an empty field), and `onTypingStop` once it's emptied, sent, put aside for an edit, or the composer
 * goes (`createTypingSignals`). It draws nothing of its own for it.
 */
export function ChatComposer({
  accessibilityLabel,
  onSend,
  onTyping,
  onTypingStop,
  maxLength,
  isDisabled = false,
  disabledReason,
  leadingAction,
  attachments,
  hasAttachments = false,
  sendBlockedReason,
  reply = null,
  edit = null,
  style,
  ref,
}: ChatComposerProps) {
  const theme = useTheme();
  const { colors, spacing } = theme;
  const [storedDraft, setDraft] = useState<ComposerDraft>({ text: '', stash: null, editingKey: null });
  // Edit mode puts the message's text in the field, and gives the draft back when it ends.
  const draft = composerDraft(storedDraft, edit === null ? null : { key: edit.key, text: edit.text });
  if (draft !== storedDraft) setDraft(draft);
  const { text } = draft;
  const setText = (next: string) => setDraft((current) => ({ ...current, text: next }));
  const [focused, setFocused] = useState(false);
  const field = useFocusRing({ textInput: true, onFocus: () => setFocused(true), onBlur: () => setFocused(false) });
  const sendButton = useFocusRing();
  const [typing] = useState(() => createTypingSignals());
  const input = useRef<ComponentRef<typeof TextInput> | null>(null);
  // Read when a stop is said, so a new handler needn't restart the effects below.
  const typingStop = useRef(onTypingStop);
  typingStop.current = onTypingStop;
  const endTyping = useCallback(() => {
    if (typing.end() === 'stop') typingStop.current?.();
  }, [typing]);

  const setInput = useCallback(
    (node: ComponentRef<typeof TextInput> | null) => {
      input.current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref !== null && ref !== undefined) ref.current = node;
    },
    [ref],
  );

  const isEditing = edit !== null;
  // A message put in the field to edit, or the composer turned off, ends the draft; so does its going.
  useEffect(() => {
    if (isEditing || isDisabled) endTyping();
  }, [isEditing, isDisabled, endTyping]);
  useEffect(() => endTyping, [endTyping]);
  const blockedReason = sendBlockedReason !== undefined && sendBlockedReason.trim() !== '' ? sendBlockedReason : null;
  const sendable = canSend(text, isDisabled, { hasAttachments, isBlocked: blockedReason !== null });
  const savable = edit !== null && canSave(text, { allowEmpty: edit.allowEmpty, isSaving: edit.isSaving, isDisabled });
  const reason = isDisabled && disabledReason !== undefined && disabledReason.trim() !== '' ? disabledReason : null;
  const helper = reason ?? charactersLeftText(text.length, maxLength);
  const mode = isEditing ? EDITING_TEXT : reply !== null ? replyingToText(reply.authorName) : null;
  const hint = [mode, helper].filter((part) => part !== null).join('. ');

  // Replying to a message, or starting to edit one: the field is where the person goes next.
  const focusKey = edit?.key ?? reply?.key ?? null;
  useEffect(() => {
    if (focusKey !== null && !isDisabled) input.current?.focus();
  }, [focusKey, isDisabled]);

  const save = () => {
    if (edit === null || !savable) return;
    edit.onSave(text.trim());
  };

  const send = () => {
    const body = textToSend(text, hasAttachments);
    if (body === null || !sendable) return;
    onSend(body);
    endTyping();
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
      {isEditing ? null : attachments}
      {reply !== null && !isEditing ? <ReplyBar reply={reply} /> : null}
      {edit !== null ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[100] }}>
          <Text variant="titleSm" numberOfLines={1} style={{ flex: 1, paddingHorizontal: spacing[100] }}>
            {EDITING_TEXT}
          </Text>
          <Button variant="secondary" onPress={() => edit.onCancel(editHasChanges(text, edit.text))}>
            {CANCEL_LABEL}
          </Button>
          {/* The view's one accent element while editing: Send makes way. */}
          <Button variant="accent" onPress={save} disabled={!savable && edit.isSaving !== true} isPending={edit.isSaving === true}>
            {SAVE_LABEL}
          </Button>
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: spacing[100] }}>
        {isEditing ? null : leadingAction}
        <TextInput
          ref={setInput}
          value={text}
          onChangeText={(next) => {
            setText(next);
            // Editing isn't writing a new message: nobody is told.
            if (isEditing) return;
            const signal = typing.change(next, Date.now());
            if (signal === 'start') onTyping?.();
            else if (signal === 'stop') onTypingStop?.();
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
          // The mode, and the visible reason or count (hidden from screen readers), are said by the field.
          accessibilityHint={hint === '' ? undefined : hint}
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
        {isEditing ? null : (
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
        )}
      </View>
      {helper !== null ? (
        <Text variant="meta" aria-hidden style={{ paddingHorizontal: spacing[300] }}>
          {helper}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * "Replying to Ada Lovelace" and what they said, beside the quote's rule (as a reply's quote in the
 * thread, `quoteColors`), with "Cancel reply". The words
 * are one element for screen readers; the button is its own, at the touch target's size.
 */
function ReplyBar({ reply }: { reply: ChatComposerReply }) {
  const { colors, spacing } = useTheme();
  const heading = replyingToText(reply.authorName);
  const text = reply.text?.trim() ?? '';
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[100] }}>
      <View
        accessible
        accessibilityLabel={text === '' ? heading : `${heading}: ${text}`}
        style={{ flex: 1, flexDirection: 'row', gap: spacing[100], paddingLeft: spacing[100] }}
      >
        <View style={{ width: 2, borderRadius: 1, backgroundColor: quoteColors(colors).rule }} />
        <View style={{ flex: 1, gap: spacing[25] }}>
          <Text variant="titleSm" numberOfLines={1}>
            {heading}
          </Text>
          {text !== '' ? (
            <Text variant="meta" numberOfLines={1}>
              {text}
            </Text>
          ) : null}
        </View>
      </View>
      <ActionButton label={CANCEL_REPLY_LABEL} onPress={reply.onCancel}>
        <Glyph name="clear" color={colors.neutralContent} />
      </ActionButton>
    </View>
  );
}
