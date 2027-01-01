// The composer's poll builder: 2–10 option fields, "Allow multiple answers", and when the poll closes
// (never, in 1 day, 3 days or a week, or at a date and time from the platform's own picker, which
// VoiceOver and TalkBack read). What the server would refuse shows under the field it's about. Also
// the toolbar's "Add a poll" button.

import { POLL_LIMITS } from '@beacon/core';
import { ActionButton, Button, Text, TextField, Tray, useTheme } from '@beacon/ui-native';
import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Platform, Pressable, Switch, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useActionSheet } from '@/components/ActionSheetHost';
import { EngagementIcon } from '@/components/engagement/EngagementIcon';
import { CLOSING_CHOICES, checkPoll, closingLabel, defaultCustomClosing, type PollClosing, type PollDraft, type PollDraftAction } from '@/lib/engagement/pollBuilder';
import { DAY_MS, MINUTE_MS } from '@/lib/time';

export interface AddPollButtonProps {
  onPress: () => void;
  /** Set while the post has attachments: a post with a poll can't have any. */
  disabledReason?: string | null;
}

/** "Add a poll", for the composer's toolbar. */
export function AddPollButton({ onPress, disabledReason = null }: AddPollButtonProps) {
  const { colors } = useTheme();
  const disabled = disabledReason !== null;
  return (
    <ActionButton
      label="Add a poll"
      accessibilityHint={disabledReason ?? 'Adds a poll under the post. A post with a poll can’t have photos or files.'}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
    >
      <EngagementIcon name="poll" color={disabled ? colors.disabledContent : colors.neutralContent} size={22} />
    </ActionButton>
  );
}

const sameClosing = (a: PollClosing, b: PollClosing) => JSON.stringify(a) === JSON.stringify(b);

export interface PollBuilderProps {
  draft: PollDraft;
  onChange: (action: PollDraftAction) => void;
  onRemove: () => void;
  /** For checking a chosen closing time; the composer updates it every minute. */
  now: number;
}

export function PollBuilder({ draft, onChange, onRemove, now }: PollBuilderProps) {
  const theme = useTheme();
  const { colors, spacing, cornerRadius } = theme;
  const showSheet = useActionSheet();
  const check = checkPoll(draft, now);
  const inputs = useRef<(ComponentRef<typeof TextInput> | null)[]>([]);
  const [choosingTime, setChoosingTime] = useState(false);

  // A new option gets the caret.
  const focusOption = useRef<number | null>(null);
  useEffect(() => {
    if (focusOption.current === null) return;
    const index = focusOption.current;
    focusOption.current = null;
    inputs.current[index]?.focus();
  }, [draft.options.length]);

  const earliest = now + POLL_LIMITS.minDurationMinutes * MINUTE_MS;
  const latest = now + POLL_LIMITS.maxDurationDays * DAY_MS;
  const setClosingTime = (time: number) => onChange({ type: 'set-closing', closing: { kind: 'at', time } });
  const startTime = draft.closing.kind === 'at' ? draft.closing.time : defaultCustomClosing(now);

  const chooseTime = () => {
    if (Platform.OS !== 'android') {
      setChoosingTime(true);
      return;
    }
    // Android shows the date, then the time, each in the platform's own dialog.
    DateTimePickerAndroid.open({
      value: new Date(startTime),
      mode: 'date',
      minimumDate: new Date(earliest),
      maximumDate: new Date(latest),
      onValueChange: (_event, date) =>
        DateTimePickerAndroid.open({
          value: date,
          mode: 'time',
          is24Hour: true,
          onValueChange: (_timeEvent, time) => {
            const chosen = new Date(date);
            chosen.setHours(time.getHours(), time.getMinutes(), 0, 0);
            setClosingTime(chosen.getTime());
          },
        }),
    });
  };

  const chooseClosing = () =>
    showSheet({
      title: 'When the poll closes',
      actions: [
        ...CLOSING_CHOICES.map((closing) => ({
          key: closingLabel(closing),
          label: closingLabel(closing),
          accessibilityHint: sameClosing(closing, draft.closing) ? 'The current choice' : undefined,
          onPress: () => onChange({ type: 'set-closing', closing }),
        })),
        { key: 'at', label: 'Choose a date and time', accessibilityHint: draft.closing.kind === 'at' ? 'The current choice' : undefined, onPress: chooseTime },
      ],
    });

  const canRemoveOptions = draft.options.length > POLL_LIMITS.minOptions;
  const row = { flexDirection: 'row', alignItems: 'center', gap: spacing[200], minHeight: theme.minTouchTarget } as const;

  return (
    <View style={{ gap: spacing[200], padding: spacing[300], borderRadius: cornerRadius.large, borderCurve: 'continuous', backgroundColor: colors.backgroundLayer1 }}>
      <View style={row}>
        <Text variant="titleSm" accessibilityRole="header" style={{ flex: 1 }}>
          Poll
        </Text>
        <Button variant="secondary" fillStyle="outline" onPress={onRemove} accessibilityHint="Takes the poll off the post">
          Remove poll
        </Button>
      </View>
      {draft.options.map((option, index) => (
        // Options have no IDs yet; a removed one shifts the rest up, which their labels say.
        <View key={index} style={{ flexDirection: 'row', alignItems: 'flex-end', gap: spacing[100] }}>
          <TextField
            ref={(input) => {
              inputs.current[index] = input;
            }}
            label={`Option ${index + 1}`}
            value={option}
            onChangeText={(text) => onChange({ type: 'set-option', index, text })}
            errorMessage={check.optionProblems[index] ?? undefined}
            returnKeyType={index < draft.options.length - 1 ? 'next' : 'done'}
            submitBehavior={index < draft.options.length - 1 ? 'submit' : 'blurAndSubmit'}
            onSubmitEditing={() => inputs.current[index + 1]?.focus()}
            style={{ flex: 1 }}
          />
          {canRemoveOptions ? (
            <ActionButton label={`Remove option ${index + 1}`} onPress={() => onChange({ type: 'remove-option', index })} style={{ marginBottom: check.optionProblems[index] !== null ? spacing[500] : 0 }}>
              <EngagementIcon name="close" color={colors.neutralContent} />
            </ActionButton>
          ) : null}
        </View>
      ))}
      {draft.options.length < POLL_LIMITS.maxOptions ? (
        <Button
          variant="secondary"
          fillStyle="outline"
          onPress={() => {
            focusOption.current = draft.options.length;
            onChange({ type: 'add-option' });
          }}
          accessibilityHint={`Polls can have up to ${POLL_LIMITS.maxOptions} options`}
          style={{ alignSelf: 'flex-start' }}
        >
          Add option
        </Button>
      ) : (
        <Text variant="meta">{`Polls can have up to ${POLL_LIMITS.maxOptions} options.`}</Text>
      )}
      <View style={row}>
        <Text variant="ui" style={{ flex: 1, color: colors.neutralContent }} accessibilityElementsHidden importantForAccessibility="no">
          Allow multiple answers
        </Text>
        <Switch
          value={draft.multipleChoice}
          onValueChange={(multipleChoice) => onChange({ type: 'set-multiple', multipleChoice })}
          accessibilityLabel="Allow multiple answers"
          // Selection is neutral, never the accent.
          trackColor={{ true: colors.neutralContent, false: colors.gray[300] }}
          ios_backgroundColor={colors.gray[300]}
          thumbColor={colors.staticWhite}
        />
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Closes: ${closingLabel(draft.closing)}`}
        accessibilityHint="Opens a list of closing times"
        onPress={chooseClosing}
        style={({ pressed }) => [row, { borderRadius: cornerRadius.medium, marginHorizontal: -spacing[100], paddingHorizontal: spacing[100], backgroundColor: pressed ? colors.gray[200] : 'transparent' }]}
      >
        <Text variant="ui" style={{ flex: 1, color: colors.neutralContent }}>
          Closes
        </Text>
        <Text variant="ui" tone="subdued">
          {closingLabel(draft.closing)}
        </Text>
      </Pressable>
      {check.closingProblem !== null ? (
        <Text variant="meta" tone="negative" accessibilityLiveRegion="polite">
          {check.closingProblem}
        </Text>
      ) : null}
      {check.hint !== null ? <Text variant="meta">{check.hint}</Text> : null}
      {Platform.OS !== 'android' ? (
        <ClosingTimeTray
          visible={choosingTime}
          start={startTime}
          earliest={earliest}
          latest={latest}
          onChoose={setClosingTime}
          onClose={() => setChoosingTime(false)}
        />
      ) : null}
    </View>
  );
}

/** iOS: the platform's date and time picker in a tray, with Done and Cancel. */
function ClosingTimeTray({
  visible,
  start,
  earliest,
  latest,
  onChoose,
  onClose,
}: {
  visible: boolean;
  start: number;
  earliest: number;
  latest: number;
  onChoose: (time: number) => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const { spacing } = theme;
  const insets = useSafeAreaInsets();
  const [value, setValue] = useState(start);
  useEffect(() => {
    if (visible) setValue(start);
  }, [visible, start]);
  return (
    <Tray visible={visible} onClose={onClose} bottomInset={insets.bottom} accessibilityLabel="Choose when the poll closes">
      <View style={{ paddingHorizontal: spacing[400], gap: spacing[200] }}>
        <Text variant="titleSm" accessibilityRole="header">
          When the poll closes
        </Text>
        <DateTimePicker
          value={new Date(value)}
          mode="datetime"
          display="inline"
          minuteInterval={5}
          minimumDate={new Date(earliest)}
          maximumDate={new Date(latest)}
          locale="en-GB"
          themeVariant={theme.colorScheme}
          onValueChange={(_event, date) => setValue(date.getTime())}
        />
        <Button
          variant="primary"
          onPress={() => {
            onChoose(value);
            onClose();
          }}
        >
          Done
        </Button>
        <Button variant="secondary" fillStyle="outline" onPress={onClose}>
          Cancel
        </Button>
      </View>
    </Tray>
  );
}
