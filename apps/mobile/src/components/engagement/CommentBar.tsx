// The comment bar at the bottom of a post's screen, above the keyboard. As in the post composer, the
// input shows mentions as a styled @Name and the segments behind it serialise to Beacon Markdown with
// serializeMention. It offers people to mention for the `@` word at the caret, says "Replying to
// {name}" or "Editing your comment" with a way to cancel, and shows what stops a comment from being
// sent before it's sent (the post composer's checks, with the comment limit). A comment put back after
// a try that may have created it goes again under that try's key; a changed version asks first.

import { ListItem, MAX_CONTENT_WIDTH, ProgressCircle, Text, useShowToast, useTheme } from '@beacon/ui-native';
import { useEffect, useMemo, useState, type ComponentRef, type Dispatch, type RefObject } from 'react';
import { Alert, Pressable, StyleSheet, Text as NativeText, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EngagementIcon } from '@/components/engagement/EngagementIcon';
import { PersonAvatar } from '@/components/PersonAvatar';
import { COMMENT_RULES, checkBody } from '@/lib/composer/limits';
import { mentionLabel, prepareBody, serializeSegments } from '@/lib/composer/segments';
import { sendFailure, type BodyRejection } from '@/lib/composer/submission';
import { commentToSend, replyingToLabel, type CommentBarAction, type CommentBarState, type NewComment } from '@/lib/engagement/commentDraft';
import { EARLIER_COMMENT_WARNING } from '@/lib/engagement/commentSubmission';
import type { ActionResult } from '@/lib/engagement/useCommentThread';
import { useMentionSuggestions } from '@/lib/engagement/useMentionSuggestions';
import { announce } from '@/lib/feedback';
import { useApi } from '@/lib/session';
import { useShowFailure } from '@/lib/toast';
import { useKeyboardVisible } from '@/lib/useKeyboardVisible';

export interface CommentBarProps {
  bar: CommentBarState;
  dispatch: Dispatch<CommentBarAction>;
  inputRef: RefObject<ComponentRef<typeof TextInput> | null>;
  /** A new comment or reply, sent optimistically. */
  onSend: (comment: NewComment) => void;
  onSaveEdit: (commentId: string, body: string) => Promise<ActionResult>;
  /** The screen opened to comment. */
  autoFocus?: boolean;
  /** The input took the caret. */
  onFocus?: () => void;
  /** A comment that wasn't sent, put back here, with the server's words about its body. */
  rejected?: BodyRejection | null;
}

export function CommentBar({ bar, dispatch, inputRef, onSend, onSaveEdit, autoFocus = false, onFocus, rejected: restoredRejection = null }: CommentBarProps) {
  const api = useApi();
  const theme = useTheme();
  const { colors, spacing } = theme;
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardVisible();
  const showToast = useShowToast();
  const showFailure = useShowFailure();
  const [saving, setSaving] = useState(false);
  const [rejected, setRejected] = useState<BodyRejection | null>(restoredRejection);
  useEffect(() => setRejected(restoredRejection), [restoredRejection]);

  const { composer, mode } = bar;
  const { segments } = composer;

  // The bar moved the caret itself: give it to the input once the new text has reached it.
  useEffect(() => {
    if (composer.forced === null) return;
    const { start, end } = composer.forced.selection;
    const frame = requestAnimationFrame(() => inputRef.current?.setSelection(start, end));
    return () => cancelAnimationFrame(frame);
  }, [composer.forced, inputRef]);

  // Serialised and checked only when the text changes, not on every caret move.
  const source = useMemo(() => serializeSegments(segments), [segments]);
  const check = useMemo(() => checkBody(source, COMMENT_RULES), [source]);
  const problem = check.problem ?? (rejected !== null && rejected.body === check.body ? rejected.message : null);
  const unchangedEdit = mode.kind === 'edit' && check.body === prepareBody(mode.comment.body);
  const canSend = !check.empty && problem === null && !saving && !unchangedEdit;

  const suggestions = useMentionSuggestions(api, segments, composer.selection);
  const { token, people } = suggestions;
  useEffect(() => {
    if (people.length > 0) announce(people.length === 1 ? '1 suggestion above the comment bar.' : `${people.length} suggestions above the comment bar.`);
  }, [people.length]);

  const send = async () => {
    if (!canSend) return;
    if (mode.kind !== 'edit') {
      const { comment, earlier } = commentToSend(bar, check.body);
      const go = () => {
        onSend(comment);
        dispatch({ type: 'sent' });
      };
      if (earlier === null) {
        go();
        return;
      }
      // A changed version goes with a new key, so both could end up posted: the person decides.
      Alert.alert('Send this version?', EARLIER_COMMENT_WARNING, [{ text: 'Cancel', style: 'cancel' }, { text: 'Send', onPress: go }], { cancelable: true });
      return;
    }
    setSaving(true);
    const result = await onSaveEdit(mode.comment.id, check.body);
    setSaving(false);
    if (result.ok) {
      dispatch({ type: 'sent' });
      showToast('positive', mode.comment.parentId === null ? 'Comment updated.' : 'Reply updated.');
      return;
    }
    // The bar keeps the changes, so Save sends them again: the toast needs no "Try again".
    const failure = sendFailure(result.error, check.body);
    if (failure.rejected !== null) {
      setRejected(failure.rejected);
      announce(failure.rejected.message);
    } else showFailure('Your changes weren’t saved', result.error);
  };

  const banner = mode.kind === 'reply' ? replyingToLabel(mode.target) : mode.kind === 'edit' ? 'Editing your comment' : null;
  const mentionStyle = { color: colors.accentContent, fontFamily: theme.textStyle('bodySm', 500).fontFamily, fontWeight: theme.textStyle('bodySm', 500).fontWeight };
  const column = { width: '100%', maxWidth: MAX_CONTENT_WIDTH, alignSelf: 'center' } as const;
  const sendLabel = mode.kind === 'edit' ? 'Save comment' : mode.kind === 'reply' ? 'Send reply' : 'Send comment';

  return (
    <View
      style={{
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: colors.gray[300],
        backgroundColor: colors.backgroundLayer1,
        paddingBottom: (keyboardVisible ? 0 : insets.bottom) + spacing[100],
      }}
    >
      {token !== null && people.length > 0 ? (
        // Not a grouping element for screen readers: the count is announced, and each row says what it does.
        <View style={[column, { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.gray[300] }]}>
          {people.map((person) => (
            <ListItem
              key={person.id}
              title={person.displayName}
              strong
              leading={<PersonAvatar person={person} size={32} />}
              accessibilityLabel={`Mention ${person.displayName}`}
              onPress={() => dispatch({ type: 'composer', action: { type: 'mention', token, person } })}
            />
          ))}
        </View>
      ) : null}
      <View style={[column, { paddingHorizontal: spacing[300] }]}>
        {banner !== null ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: theme.minTouchTarget }}>
            <Text variant="meta" style={{ flex: 1 }} accessibilityLiveRegion="polite">
              {banner}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={mode.kind === 'edit' ? 'Cancel editing' : 'Cancel reply'}
              onPress={() => dispatch({ type: 'cancel' })}
              style={({ pressed }) => ({
                width: theme.minTouchTarget,
                height: theme.minTouchTarget,
                marginRight: -spacing[200],
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: theme.minTouchTarget / 2,
                backgroundColor: pressed ? colors.gray[200] : 'transparent',
              })}
            >
              <EngagementIcon name="close" color={colors.neutralContent} />
            </Pressable>
          </View>
        ) : null}
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: spacing[100], paddingTop: banner === null ? spacing[100] : 0 }}>
          <TextInput
            ref={inputRef}
            multiline
            autoFocus={autoFocus}
            onFocus={onFocus}
            editable={!saving}
            placeholder={mode.kind === 'edit' ? 'Edit your comment' : mode.kind === 'reply' ? 'Write a reply' : 'Write a comment'}
            placeholderTextColor={colors.detailText}
            selectionColor={colors.accentContent}
            keyboardAppearance={theme.colorScheme}
            accessibilityLabel={mode.kind === 'edit' ? 'Edit comment' : mode.kind === 'reply' ? replyingToLabel(mode.target) : 'Comment'}
            accessibilityHint="Type @ to mention someone."
            onChangeText={(text) => dispatch({ type: 'composer', action: { type: 'text', text } })}
            onSelectionChange={(event) => dispatch({ type: 'composer', action: { type: 'selection', selection: event.nativeEvent.selection } })}
            textAlignVertical="top"
            style={[
              theme.textStyle('bodySm'),
              {
                flex: 1,
                minHeight: theme.minTouchTarget,
                maxHeight: 140,
                color: colors.bodyText,
                backgroundColor: colors.backgroundBase,
                borderRadius: theme.cornerRadius.extraLarge,
                borderCurve: 'continuous',
                paddingHorizontal: spacing[300],
                paddingTop: spacing[100],
                paddingBottom: spacing[100],
                writingDirection: 'auto',
              },
            ]}
          >
            {segments.map((segment, index) =>
              segment.kind === 'text' ? (
                <NativeText key={index}>{segment.text}</NativeText>
              ) : (
                <NativeText key={index} style={mentionStyle}>
                  {mentionLabel(segment.name)}
                </NativeText>
              ),
            )}
          </TextInput>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={sendLabel}
            accessibilityState={{ disabled: !canSend, busy: saving }}
            disabled={!canSend}
            onPress={send}
            style={({ pressed }) => ({
              width: theme.minTouchTarget,
              height: theme.minTouchTarget,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: theme.minTouchTarget / 2,
              backgroundColor: pressed ? colors.gray[200] : 'transparent',
            })}
          >
            {saving ? (
              <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                <ProgressCircle size="S" />
              </View>
            ) : (
              <EngagementIcon name="send" color={canSend ? colors.accentContent : colors.disabledContent} size={22} />
            )}
          </Pressable>
        </View>
        {problem !== null || check.counter !== null ? (
          <Text variant="meta" tone={problem !== null ? 'negative' : 'default'} accessibilityLiveRegion="polite" style={{ paddingTop: spacing[75], paddingHorizontal: spacing[100] }}>
            {problem ?? check.counter}
          </Text>
        ) : null}
      </View>
    </View>
  );
}
