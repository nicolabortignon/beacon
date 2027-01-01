import {POLL_LIMITS, type PollInput} from '@beacon/core';
import {
  ActionButton,
  Picker,
  PickerItem,
  ProgressCircle,
  Switch,
  Text,
  TextField
} from '@react-spectrum/s2';
import AddIcon from '@react-spectrum/s2/icons/Add';
import ChartBarVertIcon from '@react-spectrum/s2/icons/ChartBarVert';
import CloseIcon from '@react-spectrum/s2/icons/Close';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {lazy, type ReactNode, Suspense, useEffect, useId, useRef, useState} from 'react';
import {
  addOption,
  newPollDraft,
  type PollClosing,
  type PollDraft,
  type PollDraftErrors,
  pollDraftErrors,
  removeOption,
  toPollInput
} from './pollDraft';

const builder = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  marginX: 12,
  marginBottom: 8,
  padding: 12,
  borderRadius: 'default',
  backgroundColor: 'gray-50',
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-200'
});

const titleRow = style({display: 'flex', alignItems: 'center', justifyContent: 'space-between'});

const title = style({font: 'ui', fontWeight: 'bold', margin: 0});

const optionRow = style({display: 'flex', alignItems: 'end', gap: 4});

const closingRow = style({display: 'flex', flexWrap: 'wrap', alignItems: 'start', gap: 12});

const addRow = style({display: 'flex', paddingX: 8, paddingBottom: 4});

/** The date and time picker, with the date library, loads only when it's chosen. */
const ClosingDatePicker = lazy(() => import('./ClosingDatePicker'));

const CLOSING_CHOICES: {id: PollClosing; label: string}[] = [
  {id: 'never', label: 'Never'},
  {id: '1d', label: 'In 1 day'},
  {id: '3d', label: 'In 3 days'},
  {id: '1w', label: 'In 1 week'},
  {id: 'custom', label: 'On a date and time'}
];

/** A sensible first choice of date and time: this time tomorrow, on the next hour. */
function tomorrowOnTheHour(): string {
  const at = new Date(Date.now() + 24 * 60 * 60_000);
  at.setHours(at.getHours() + 1, 0, 0, 0);
  return at.toISOString();
}

export interface PollBuilderProps {
  draft: PollDraft;
  /** What's wrong, once the reader has tried to post. */
  errors: PollDraftErrors | null;
  onChange: (draft: PollDraft) => void;
  onRemove: () => void;
  /** Changes when posting found something wrong: focus goes to the first field that's wrong. */
  focusErrorSignal?: number;
}

/**
 * Writing a poll under a new post, whose text is the question: two to ten options ("Add option"
 * adds one, each past the second can be removed), "Allow multiple answers", and when it closes:
 * never, in a day, three days or a week, or at a date and time.
 */
export function PollBuilder({
  draft,
  errors,
  onChange,
  onRemove,
  focusErrorSignal = 0
}: PollBuilderProps) {
  const titleId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const fields = useRef(new Map<string, {focus(): void}>());
  // The option field that should take focus: the first when the poll appears, a new one when
  // it's added, or the one before when one is removed.
  const [focusKey, setFocusKey] = useState<string | null>(draft.options[0]?.key ?? null);
  useEffect(() => {
    if (focusKey === null) return;
    fields.current.get(focusKey)?.focus();
    setFocusKey(null);
  }, [focusKey]);
  useEffect(() => {
    if (focusErrorSignal === 0) return;
    rootRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [focusErrorSignal]);

  const setText = (key: string, text: string) =>
    onChange({
      ...draft,
      options: draft.options.map(option => (option.key === key ? {...option, text} : option))
    });

  return (
    <div ref={rootRef} role="group" aria-labelledby={titleId} className={builder}>
      <div className={titleRow}>
        <p id={titleId} className={title}>
          Poll
        </p>
        <ActionButton isQuiet size="S" aria-label="Remove poll" onPress={onRemove}>
          <CloseIcon />
        </ActionButton>
      </div>
      {draft.options.map((option, index) => {
        const error = errors?.options[index] ?? null;
        return (
          <div key={option.key} className={optionRow}>
            <TextField
              ref={field => {
                if (field) fields.current.set(option.key, field);
                else fields.current.delete(option.key);
              }}
              label={`Option ${index + 1}`}
              value={option.text}
              onChange={text => setText(option.key, text)}
              validationBehavior="aria"
              isInvalid={error !== null}
              errorMessage={error ?? undefined}
              styles={style({flexGrow: 1})}
            />
            {index >= POLL_LIMITS.minOptions && (
              <ActionButton
                isQuiet
                aria-label={`Remove option ${index + 1}`}
                onPress={() => {
                  onChange(removeOption(draft, option.key));
                  setFocusKey(draft.options[index - 1]?.key ?? null);
                }}>
                <CloseIcon />
              </ActionButton>
            )}
          </div>
        );
      })}
      {draft.options.length < POLL_LIMITS.maxOptions && (
        <div>
          <ActionButton
            isQuiet
            onPress={() => {
              const next = addOption(draft);
              onChange(next);
              setFocusKey(next.options.at(-1)?.key ?? null);
            }}>
            <AddIcon />
            <Text>Add option</Text>
          </ActionButton>
        </div>
      )}
      <Switch
        isSelected={draft.multipleChoice}
        onChange={multipleChoice => onChange({...draft, multipleChoice})}>
        Allow multiple answers
      </Switch>
      <div className={closingRow}>
        <Picker
          label="Poll closes"
          items={CLOSING_CHOICES}
          selectedKey={draft.closing}
          onSelectionChange={key => {
            const closing = (key ?? 'never') as PollClosing;
            onChange({
              ...draft,
              closing,
              closesAt: closing === 'custom' ? (draft.closesAt ?? tomorrowOnTheHour()) : draft.closesAt
            });
          }}
          styles={style({width: 208})}>
          {choice => <PickerItem id={choice.id}>{choice.label}</PickerItem>}
        </Picker>
        {draft.closing === 'custom' && (
          <Suspense
            fallback={<ProgressCircle size="S" isIndeterminate aria-label="Loading the date picker" />}>
            <ClosingDatePicker
              value={draft.closesAt}
              onChange={closesAt => onChange({...draft, closesAt})}
              error={errors?.closesAt ?? null}
            />
          </Suspense>
        )}
      </div>
    </div>
  );
}

export interface PollComposer {
  /** The poll being written, or null. Attachments are off while there's one (track B4b). */
  draft: PollDraft | null;
  /** "Add poll", or the poll being written: goes in the composer's frame, above its footer. */
  builder: ReactNode;
  /** Checks the poll before posting, and shows what's wrong. True when there's nothing wrong. */
  check: () => boolean;
  /** The new post's `poll`, with preset closing times counted from now. */
  input: () => PollInput | null;
  /** Empties the composer of its poll, once the post has gone. */
  reset: () => void;
}

/**
 * The composer's poll (see composer/Composer.tsx): whether there is one, the builder, and its
 * checks. `isAddDisabled` keeps "Add poll" off, e.g. while the post has attachments.
 */
export function usePollComposer({isAddDisabled = false}: {isAddDisabled?: boolean} = {}): PollComposer {
  const [draft, setDraft] = useState<PollDraft | null>(null);
  const [isChecked, setChecked] = useState(false);
  const [focusError, setFocusError] = useState(0);
  const addButton = useRef<{focus(): void} | null>(null);
  const [focusAdd, setFocusAdd] = useState(false);
  useEffect(() => {
    if (!focusAdd) return;
    addButton.current?.focus();
    setFocusAdd(false);
  }, [focusAdd]);

  const reset = () => {
    setDraft(null);
    setChecked(false);
  };
  const errors = draft && isChecked ? pollDraftErrors(draft) : null;
  return {
    draft,
    builder: draft ? (
      <PollBuilder
        draft={draft}
        errors={errors}
        onChange={setDraft}
        onRemove={() => {
          reset();
          setFocusAdd(true);
        }}
        focusErrorSignal={focusError}
      />
    ) : (
      <div className={addRow}>
        <ActionButton
          ref={addButton as never}
          isQuiet
          isDisabled={isAddDisabled}
          onPress={() => setDraft(newPollDraft())}>
          <ChartBarVertIcon />
          <Text>Add poll</Text>
        </ActionButton>
      </div>
    ),
    check: () => {
      if (!draft) return true;
      setChecked(true);
      if (pollDraftErrors(draft) === null) return true;
      setFocusError(signal => signal + 1);
      return false;
    },
    input: () => (draft ? toPollInput(draft) : null),
    reset
  };
}
