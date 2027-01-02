import {checkReportNote, type ModerationCase, type ReportedContentKind} from '@beacon/core';
import {AlertDialog, Button, DialogContainer, TextArea} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useRef, useState} from 'react';
import {CONTENT_KIND_WORDS, type ResolveAction, useResolveCase} from '../lib/moderation';

const actions = style({display: 'flex', flexWrap: 'wrap', gap: 8});

const dialogBody = style({display: 'flex', flexDirection: 'column', gap: 16});

const paragraph = style({margin: 0});

/** Who reads a decision's note, as the note's field says it. */
export const NOTE_DESCRIPTION = 'Moderators and admins can read this note, in the audit log too.';

/**
 * An open case's decisions: "Dismiss…" and "Remove…", each asking first in an S2 `AlertDialog`
 * (removing is destructive) with an optional note. What happens next (the decided case, a toast,
 * a decision someone else made first) is `useResolveCase`'s.
 */
export function CaseDecision({moderationCase}: {moderationCase: ModerationCase}) {
  // S2's DialogContainer keeps the last dialog it showed mounted after it closes, so each opening
  // is a fresh dialog (its own key): a note typed for one decision never carries over to the next.
  const [asking, setAsking] = useState<{action: ResolveAction; opening: number} | null>(null);
  const openings = useRef(0);
  const ask = (action: ResolveAction) => {
    openings.current += 1;
    setAsking({action, opening: openings.current});
  };
  const dismiss = useResolveCase(moderationCase.id, 'dismiss');
  const remove = useResolveCase(moderationCase.id, 'remove');
  return (
    <div className={actions}>
      <Button
        variant="secondary"
        isPending={dismiss.isPending}
        isDisabled={remove.isPending}
        onPress={() => ask('dismiss')}>
        Dismiss…
      </Button>
      <Button
        variant="secondary"
        isPending={remove.isPending}
        isDisabled={dismiss.isPending}
        onPress={() => ask('remove')}>
        Remove…
      </Button>
      <DialogContainer onDismiss={() => setAsking(null)}>
        {asking && (
          <DecisionDialog
            key={asking.opening}
            action={asking.action}
            kind={moderationCase.contentKind}
            onDecide={note => (asking.action === 'dismiss' ? dismiss : remove).mutate(note)}
          />
        )}
      </DialogContainer>
    </div>
  );
}

/**
 * Asks before deciding, with the note. The note follows the same rules as a report's
 * (`checkReportNote`): the field says what's wrong as soon as it is, and the decision waits until
 * it's put right (S2's alert dialog closes on its primary button, so it can't refuse a press).
 */
function DecisionDialog({
  action,
  kind,
  onDecide
}: {
  action: ResolveAction;
  kind: ReportedContentKind;
  onDecide: (note: string | null) => void;
}) {
  const [note, setNote] = useState('');
  const checked = checkReportNote(note);
  const word = CONTENT_KIND_WORDS[kind];
  const isRemove = action === 'remove';
  return (
    <AlertDialog
      title={isRemove ? `Remove this ${word}?` : 'Dismiss this report?'}
      variant={isRemove ? 'destructive' : 'confirmation'}
      primaryActionLabel={isRemove ? 'Remove' : 'Dismiss'}
      cancelLabel="Cancel"
      isPrimaryActionDisabled={!checked.ok}
      onPrimaryAction={() => {
        if (checked.ok) onDecide(checked.note);
      }}>
      <div className={dialogBody}>
        <p className={paragraph}>
          {isRemove
            ? 'It’s removed for everyone and shows as removed by a moderator. You can’t undo this.'
            : `Nothing changes for the ${word}, and the report is closed with no action.`}
        </p>
        <TextArea
          label="Note (optional)"
          description={NOTE_DESCRIPTION}
          value={note}
          onChange={setNote}
          isInvalid={!checked.ok}
          errorMessage={checked.ok ? undefined : checked.message}
        />
      </div>
    </AlertDialog>
  );
}
