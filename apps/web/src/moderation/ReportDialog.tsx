import {
  checkReportNote,
  MODERATION_LIMITS,
  REPORT_REASON_OPTIONS,
  type ReportReason,
  type ReportTarget
} from '@beacon/core';
import {
  Button,
  ButtonGroup,
  Content,
  Dialog,
  Form,
  Heading,
  InlineAlert,
  Radio,
  RadioGroup,
  TextArea
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {type FormEvent, useEffect, useRef, useState} from 'react';
import {ModalContext, useSlottedContext} from 'react-aria-components';
import {focusFirstInvalid} from '../app/focusFirstInvalid';
import {errorMessage} from '../lib/errors';
import {formatWait} from '../lib/format';
import {problemOf} from '../lib/http';
import {useReport, useReportSending} from '../lib/reports';
import {toast} from '../lib/toast';

/** What the dialog calls the thing reported: "Report this post?". */
export type ReportContentLabel = 'post' | 'comment' | 'reply' | 'message';

export interface ReportDialogProps {
  target: ReportTarget;
  contentLabel: ReportContentLabel;
  /** Closes the dialog: render it in a `DialogContainer` whose `onDismiss` closes it too. */
  onClose: () => void;
}

const body = style({font: 'body', color: 'body', margin: 0});

function noteError(note: string): string | null {
  const checked = checkReportNote(note);
  return checked.ok ? null : checked.message;
}

/** Why the server didn't take the report, in words for the reader. */
function refusal(error: unknown, contentLabel: ReportContentLabel): string {
  return errorMessage(error, {
    not_found: 'This is no longer available.',
    rate_limited: `You can send ${MODERATION_LIMITS.reportsPerHour} reports an hour. Try again ${formatWait(
      problemOf(error)?.retryAfterSeconds
    )}.`,
    forbidden: `You can’t report your own ${contentLabel}.`
  });
}

/**
 * Reporting a post or a comment to its moderators (Eltanin): why (one of the reasons, each with a
 * line saying what it covers) and, if the reader wants, some details. Sent, it closes with a
 * toast; refused, it stays open with the reason in an alert, so nothing chosen or typed is lost.
 * A report the reader closed the dialog on is told in a toast, even if the dialog has been opened
 * again meanwhile: that one shows the report as on its way until it's answered.
 */
export function ReportDialog({target, contentLabel, onClose}: ReportDialogProps) {
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<{id: number; message: string} | null>(null);
  const fields = useRef<HTMLDivElement>(null);
  // S2's DialogContainer keeps a closed dialog mounted, so whether it's still open comes from
  // its modal: a report the reader closed the dialog on (Escape while sending) is told in a toast.
  // Once another dialog replaces this one, it stays closed.
  const modalIsOpen = useSlottedContext(ModalContext)?.isOpen ?? true;
  const isOpen = useRef(modalIsOpen);
  useEffect(() => {
    isOpen.current = modalIsOpen;
  }, [modalIsOpen]);
  // The mutation's own callbacks, so what became of the report is told even after this dialog
  // has been replaced by another for the same item.
  const report = useReport(target, {
    onSuccess: ({alreadyReported}) => {
      if (alreadyReported) toast('neutral', 'You’ve already reported this');
      else toast('positive', 'Report sent');
      // The item is reported: whichever dialog about it is open has nothing left to do.
      onClose();
    },
    onError: error => {
      const problem = problemOf(error);
      if (problem?.code === 'validation_failed' && isOpen.current) {
        const errors = problem.fieldErrorsIn(['reason', 'note']);
        if (Object.keys(errors).length > 0) {
          setFieldErrors(errors);
          return;
        }
      }
      const message = refusal(error, contentLabel);
      if (isOpen.current) setFailure(previous => ({id: (previous?.id ?? 0) + 1, message}));
      else toast('negative', `The report wasn’t sent. ${message}`);
    }
  });
  // One report at a time: this dialog's, or one about the same item from a dialog closed since.
  const sending = useReportSending(target) || report.isPending;
  // Server errors on fields: focus the first one, so its message is read out.
  useEffect(() => {
    if (Object.keys(fieldErrors).length > 0) focusFirstInvalid(fields.current);
  }, [fieldErrors]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const checked = checkReportNote(note);
    // The fields' own checks ran before this; they refuse the same. One report at a time.
    if (reason === null || !checked.ok || sending) return;
    setFailure(null);
    report.mutate({reason, ...(checked.note !== null && {note: checked.note})});
  }

  return (
    <Dialog size="M">
      <Heading slot="title">{`Report this ${contentLabel}?`}</Heading>
      <Content>
        <div ref={fields} className={style({display: 'flex', flexDirection: 'column', gap: 16})}>
          <p className={body}>
            The moderators will see your report and who sent it. The author won’t know it was you.
          </p>
          {failure && (
            <InlineAlert key={failure.id} variant="negative" autoFocus>
              <Content>{failure.message}</Content>
            </InlineAlert>
          )}
          <Form onSubmit={submit} validationErrors={fieldErrors}>
            <RadioGroup
              label="Why are you reporting this?"
              name="reason"
              isRequired
              value={reason}
              onChange={value => {
                setReason(value as ReportReason);
                setFieldErrors({});
              }}
              // React Aria leaves a required group's empty value to the browser, whose words these
              // replace; the server's words for anything else.
              errorMessage={({validationDetails, validationErrors}) =>
                validationDetails.valueMissing ? 'Choose a reason.' : validationErrors.join(' ')
              }>
              {REPORT_REASON_OPTIONS.map(option => (
                <Radio key={option.value} value={option.value} description={option.description}>
                  {option.label}
                </Radio>
              ))}
            </RadioGroup>
            <TextArea
              label="Add details (optional)"
              name="note"
              description={`Up to ${MODERATION_LIMITS.noteMaxLength} characters.`}
              value={note}
              onChange={value => {
                setNote(value);
                setFieldErrors({});
              }}
              validate={noteError}
            />
          </Form>
        </div>
      </Content>
      <ButtonGroup>
        <Button variant="secondary" onPress={onClose}>
          Cancel
        </Button>
        {/* Outside the form, so it submits it through the browser (which runs the fields'
            checks first, and focuses the first one refused). */}
        <Button
          variant="accent"
          isPending={sending}
          onPress={() => fields.current?.querySelector('form')?.requestSubmit()}>
          Report
        </Button>
      </ButtonGroup>
    </Dialog>
  );
}
