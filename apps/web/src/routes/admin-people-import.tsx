import type {ImportOutcome, ImportPreview, ImportResult} from '@beacon/core';
import {
  AlertDialog,
  Button,
  ButtonGroup,
  Content,
  DialogContainer,
  DropZone,
  FileTrigger,
  Heading,
  IllustratedMessage,
  InlineAlert,
  LinkButton,
  Picker,
  PickerItem
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';
import {PageLayout} from '../app/PageLayout';
import {errorMessage} from '../lib/errors';
import {problemOf} from '../lib/http';
import {ADMIN_PEOPLE_KEY} from '../lib/peopleAdmin';
import {
  IMPORT_TEMPLATE,
  ImportFileError,
  OUTCOME_LABELS,
  downloadCsv,
  importSummary,
  peopleImportApi,
  readImportFile,
  resultFileName,
  resultSummary
} from '../lib/peopleImport';
import {useCurrentUser} from '../lib/session';
import {toast, tryAgain} from '../lib/toast';
import {ImportRows} from '../people-admin/ImportRows';
import {announce} from '../ui/announce';
import {measure} from '../ui/layout' with {type: 'macro'};
import {metaFont} from '../ui/meta' with {type: 'macro'};

/** A file chosen to import: its name and text. */
interface ChosenFile {
  name: string;
  csv: string;
}

type Step =
  /** `again`: back from a later step, so focus moves to its heading. */
  | {kind: 'choose'; problems?: string[]; again?: boolean}
  | {kind: 'preview'; file: ChosenFile; preview: ImportPreview}
  | {kind: 'done'; file: ChosenFile; result: ImportResult; downloaded: boolean};

const section = style({display: 'flex', flexDirection: 'column', gap: 16});
// Headings take focus only from code, when a step replaces the button that had it: no ring, as
// for the page's own heading.
const heading = style({font: 'heading', color: 'heading', margin: 0, outlineStyle: 'none'});
// Sentences keep a readable length on the page's whole width; the preview's table spans it.
const text = style({font: 'body', color: 'body', margin: 0, ...measure()});
// Alerts hold sentences too (S2's InlineAlert has no width of its own).
const readable = style({...measure()});
const list = style({font: 'body', color: 'body', margin: 0, paddingStart: 20});
// Column names and values as typed: Geist Mono at 12px.
const code = style({...metaFont(), color: 'body'});
const dropZone = style({width: 'full', minHeight: 240});
const toolbar = style({display: 'flex', flexWrap: 'wrap', alignItems: 'end', gap: 16});

/**
 * A section heading that takes focus when it appears, when `focus` says so: the step before it
 * had focus on a button that's gone.
 */
function StepHeading({id, focus, children}: {id: string; focus: boolean; children: string}) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) ref.current?.focus();
  }, [focus]);
  return (
    <h2 id={id} ref={ref} tabIndex={-1} className={heading}>
      {children}
    </h2>
  );
}

const people = (count: number) =>
  count === 1 ? '1 person' : `${count.toLocaleString('en-GB')} people`;

/**
 * Admin › People › Import people (Enif, part 2): choose a CSV file, see what importing it would
 * do row by row, import it, then download the results with the new invite links, which Beacon
 * shows only once.
 */
export function AdminPeopleImportPage() {
  const user = useCurrentUser();
  const queryClient = useQueryClient();
  const [step, setStep] = useState<Step>({kind: 'choose'});
  const [isReading, setIsReading] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);

  const check = useMutation({
    mutationFn: async (file: ChosenFile) => ({
      file,
      preview: await peopleImportApi.preview(file.csv)
    }),
    onSuccess: ({file, preview}) => {
      setStep({kind: 'preview', file, preview});
      announce(`Preview of ${file.name}: ${importSummary(preview.counts)}.`);
    },
    onError: (error, file) => {
      const problem = problemOf(error);
      if (problem?.code === 'validation_failed') {
        const messages = problem.problem?.errors?.map(error => error.message) ?? [];
        setStep({kind: 'choose', problems: messages.length > 0 ? messages : [errorMessage(error)]});
        return;
      }
      toast(
        'negative',
        `${file.name} wasn’t checked. ${errorMessage(error)}`,
        tryAgain(error, () => check.mutate(file))
      );
    }
  });

  const apply = useMutation({
    // The result holds the only copy of the new links: it goes from the cache as soon as this
    // page stops showing it, rather than lingering.
    gcTime: 0,
    mutationFn: async (file: ChosenFile) => ({file, result: await peopleImportApi.apply(file.csv)}),
    onSuccess: ({file, result}) => {
      setStep({kind: 'done', file, result, downloaded: false});
      void queryClient.invalidateQueries({queryKey: ADMIN_PEOPLE_KEY});
      void queryClient.invalidateQueries({queryKey: ['users']});
    },
    onError: (error, file) => {
      const problem = problemOf(error);
      if (problem?.code === 'validation_failed' || problem?.code === 'email_taken') {
        // Someone changed people since the preview: nothing was imported. Check again.
        toast('negative', 'Nothing was imported: people changed since the preview. It’s updated.');
        check.mutate(file);
        return;
      }
      toast(
        'negative',
        `Nothing was imported. ${errorMessage(error)}`,
        tryAgain(error, () => apply.mutate(file))
      );
    }
  });

  async function choose(file: File) {
    setIsReading(true);
    try {
      check.mutate({name: file.name, csv: await readImportFile(file)});
    } catch (error) {
      if (!(error instanceof ImportFileError)) throw error;
      setStep({kind: 'choose', problems: [error.message]});
    } finally {
      setIsReading(false);
    }
  }

  if (!user) return null;
  return (
    <PageLayout
      title="Import people"
      description="Invite and update many people at once, from a spreadsheet saved as CSV."
      actions={
        <LinkButton href="/admin/people" variant="secondary">
          Back to People
        </LinkButton>
      }>
      {step.kind === 'choose' && (
        <ChooseFile
          problems={step.problems}
          focusHeading={step.again === true && !step.problems}
          isPending={isReading || check.isPending}
          onFile={file => void choose(file)}
          canImportAdmins={user.orgRole === 'owner'}
        />
      )}
      {step.kind === 'preview' && (
        <PreviewStep
          // A new preview starts with its own filter and pages.
          key={`${step.file.name}:${step.preview.rows.length}:${JSON.stringify(step.preview.counts)}`}
          file={step.file}
          preview={step.preview}
          isImporting={apply.isPending}
          onImport={() => setIsConfirming(true)}
          onChooseAgain={() => setStep({kind: 'choose', again: true})}
        />
      )}
      {step.kind === 'done' && (
        <DoneStep
          result={step.result}
          downloaded={step.downloaded}
          onDownload={() => {
            downloadCsv(resultFileName(), step.result.resultCsv);
            setStep({...step, downloaded: true});
          }}
          onAgain={() => {
            apply.reset();
            setStep({kind: 'choose', again: true});
          }}
        />
      )}
      <DialogContainer onDismiss={() => setIsConfirming(false)}>
        {isConfirming && step.kind === 'preview' && (
          <AlertDialog
            title={`Import ${people(step.preview.counts.create + step.preview.counts.update)}?`}
            variant="confirmation"
            primaryActionLabel="Import"
            cancelLabel="Cancel"
            onPrimaryAction={() => apply.mutate(step.file)}>
            {confirmation(step.preview)}
          </AlertDialog>
        )}
      </DialogContainer>
    </PageLayout>
  );
}

/** What the confirmation says an import will do. */
function confirmation({counts}: ImportPreview): string {
  const invited =
    counts.create > 0
      ? `${people(counts.create)} will be invited, and you’ll get their links in a file to download. `
      : '';
  const updated = counts.update > 0 ? `${people(counts.update)} will be updated. ` : '';
  return `${invited}${updated}Nobody’s role or status changes, and nobody is told until you share their link.`;
}

function ChooseFile({
  problems,
  focusHeading,
  isPending,
  onFile,
  canImportAdmins
}: {
  problems?: string[];
  focusHeading: boolean;
  isPending: boolean;
  onFile: (file: File) => void;
  canImportAdmins: boolean;
}) {
  return (
    <>
      <section className={section} aria-labelledby="import-choose">
        <StepHeading id="import-choose" focus={focusHeading}>
          Choose a file
        </StepHeading>
        {problems && (
          <InlineAlert variant="negative" autoFocus styles={readable}>
            <Heading>This file can’t be imported</Heading>
            <Content>
              <ul className={list}>
                {problems.map(problem => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
            </Content>
          </InlineAlert>
        )}
        <DropZone
          size="L"
          styles={dropZone}
          aria-label="Drop a CSV file to import"
          onDrop={async event => {
            const item = event.items.find(item => item.kind === 'file');
            if (item?.kind === 'file') onFile(await item.getFile());
          }}>
          <IllustratedMessage>
            <Heading>Drag and drop a CSV file</Heading>
            <Content>Or choose one. Up to 3,000 people, and at most 1 MiB.</Content>
            <ButtonGroup>
              <FileTrigger
                acceptedFileTypes={['.csv', 'text/csv']}
                onSelect={files => {
                  const file = files?.[0];
                  if (file) onFile(file);
                }}>
                <Button variant="accent" isPending={isPending}>
                  Choose file
                </Button>
              </FileTrigger>
            </ButtonGroup>
          </IllustratedMessage>
        </DropZone>
      </section>
      <section className={section} aria-labelledby="import-columns">
        <h2 id="import-columns" className={heading}>
          What the file needs
        </h2>
        <p className={text}>
          A header row naming its columns, in any order, then a row for each person. Only{' '}
          <span className={code}>email</span> is required.
        </p>
        <ul className={list}>
          <li>
            <span className={code}>email</span>: their work email address, which Beacon matches
            people by
          </li>
          <li>
            <span className={code}>name</span>: for people who haven’t joined yet; they can change
            it when they accept
          </li>
          <li>
            <span className={code}>title</span>, <span className={code}>department</span>,{' '}
            <span className={code}>location</span>
          </li>
          <li>
            <span className={code}>manager email</span>: someone in the file, or already in Beacon
          </li>
          <li>
            <span className={code}>role</span>: <span className={code}>member</span> or{' '}
            <span className={code}>admin</span>, for people who haven’t joined yet
            {canImportAdmins ? '' : ' (only owners can import admins)'}
          </li>
        </ul>
        <p className={text}>
          Blank cells leave things as they are. People who have already joined keep their name and
          role; deactivated people are left alone.
        </p>
        <div>
          <Button
            variant="secondary"
            onPress={() => downloadCsv('beacon-people-template.csv', IMPORT_TEMPLATE)}>
            Download template
          </Button>
        </div>
      </section>
    </>
  );
}

type Shown = 'all' | ImportOutcome;

function PreviewStep({
  file,
  preview,
  isImporting,
  onImport,
  onChooseAgain
}: {
  file: ChosenFile;
  preview: ImportPreview;
  isImporting: boolean;
  onImport: () => void;
  onChooseAgain: () => void;
}) {
  const {counts} = preview;
  const [shown, setShown] = useState<Shown>(counts.problem > 0 ? 'problem' : 'all');
  const rows = shown === 'all' ? preview.rows : preview.rows.filter(row => row.outcome === shown);
  const changes = counts.create + counts.update;
  const options: {id: Shown; label: string; count: number}[] = [
    {id: 'all', label: 'All rows', count: preview.rows.length},
    {id: 'problem', label: 'Problems', count: counts.problem},
    {id: 'create', label: OUTCOME_LABELS.create, count: counts.create},
    {id: 'update', label: 'Updates', count: counts.update},
    {id: 'unchanged', label: OUTCOME_LABELS.unchanged, count: counts.unchanged}
  ];
  return (
    <section className={section} aria-labelledby="import-preview">
      <StepHeading id="import-preview" focus>
        {`Preview of ${file.name}`}
      </StepHeading>
      <p className={text}>{importSummary(counts)}</p>
      {counts.problem > 0 ? (
        <InlineAlert variant="negative" styles={readable}>
          <Heading>
            {counts.problem === 1
              ? 'Fix 1 row before importing'
              : `Fix ${counts.problem.toLocaleString('en-GB')} rows before importing`}
          </Heading>
          <Content>
            Correct them in your spreadsheet, save it as CSV UTF-8, then choose it again. Nothing is
            imported until every row can be.
          </Content>
        </InlineAlert>
      ) : (
        changes === 0 && (
          <InlineAlert variant="informative" styles={readable}>
            <Heading>Nothing to change</Heading>
            <Content>Everyone in this file is already in Beacon as the file says.</Content>
          </InlineAlert>
        )
      )}
      <div className={toolbar}>
        <Picker label="Show" selectedKey={shown} onSelectionChange={key => setShown(key as Shown)}>
          {options
            .filter(option => option.id === 'all' || option.count > 0)
            .map(option => (
              <PickerItem key={option.id} id={option.id}>
                {`${option.label} (${option.count.toLocaleString('en-GB')})`}
              </PickerItem>
            ))}
        </Picker>
      </div>
      <ImportRows key={shown} rows={rows} label={`Rows of ${file.name}`} />
      <ButtonGroup>
        {/* Nothing to import: no button to press. Problems: the count says what's waiting. */}
        {changes > 0 && (
          <Button
            variant="accent"
            isDisabled={counts.problem > 0}
            isPending={isImporting}
            onPress={onImport}>
            {`Import ${people(changes)}`}
          </Button>
        )}
        <Button variant="secondary" onPress={onChooseAgain}>
          Choose another file
        </Button>
      </ButtonGroup>
    </section>
  );
}

function DoneStep({
  result,
  downloaded,
  onDownload,
  onAgain
}: {
  result: ImportResult;
  downloaded: boolean;
  onDownload: () => void;
  onAgain: () => void;
}) {
  return (
    <section className={section} aria-labelledby="import-done">
      <h2 id="import-done" className={heading}>
        Imported
      </h2>
      <InlineAlert variant="positive" autoFocus styles={readable}>
        <Heading>Import complete</Heading>
        <Content>
          {resultSummary(result.counts, result.invitesSent)}
          {result.invitesSent > 0 &&
            (downloaded
              ? ' Share each link with its person: they use it to join.'
              : ' Download the results now: the links can’t be shown again.')}
        </Content>
      </InlineAlert>
      <ButtonGroup>
        <Button variant="accent" onPress={onDownload}>
          Download results
        </Button>
        <Button variant="secondary" onPress={onAgain}>
          Import another file
        </Button>
      </ButtonGroup>
      <ImportRows rows={result.rows} label="Imported rows" />
    </section>
  );
}
