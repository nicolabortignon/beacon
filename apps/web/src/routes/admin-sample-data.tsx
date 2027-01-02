import {
  type ApiErrorCode,
  SAMPLE_DATA_SIZES,
  type SampleDataCounts,
  type SampleDataSize,
  type SampleDataState,
  type SampleDataStatus,
  type SampleDataStep
} from '@beacon/core';
import {
  AlertDialog,
  Button,
  ButtonGroup,
  Content,
  DialogTrigger,
  Heading,
  IllustratedMessage,
  InlineAlert,
  LinkButton,
  ProgressBar,
  ProgressCircle,
  Radio,
  RadioGroup
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';
import {VisuallyHidden} from 'react-aria-components';
import {DocumentTitle} from '../app/DocumentTitle';
import {PageHeading} from '../app/PageHeading';
import {PageLayout, PageSection} from '../app/PageLayout';
import {errorMessage} from '../lib/errors';
import {formatDateTime} from '../lib/format';
import {problemOf} from '../lib/http';
import {sampleDataApi, sampleDataQuery} from '../lib/sampleData';
import {setupStatusQuery, useCurrentUser} from '../lib/session';
import {toast} from '../lib/toast';
import {metaFont} from '../ui/meta' with {type: 'macro'};

/** The section's heading says where sample data stands, and takes focus when that changes. */
const HEADINGS: Record<SampleDataState, string> = {
  none: 'Add sample data',
  adding: 'Adding sample data',
  ready: 'Sample data added',
  removing: 'Removing sample data',
  failed: 'Something went wrong'
};

const SIZE_HINTS: Record<SampleDataSize, string> = {
  50: 'A small team: quick to add and easy to look through.',
  300: 'A mid-sized company with a few levels of managers.',
  3000: 'A large organisation. Adding it takes a few seconds.'
};

const STEPS: Record<SampleDataStep, string> = {
  people: 'Creating people and reporting lines',
  groups: 'Creating groups',
  posts: 'Writing posts',
  engagement: 'Adding comments, reactions and polls',
  views: 'Recording who has seen posts',
  finishing: 'Finishing up'
};

const COUNTS: readonly {key: keyof SampleDataCounts; label: string}[] = [
  {key: 'people', label: 'People'},
  {key: 'groups', label: 'Groups'},
  {key: 'posts', label: 'Posts'},
  {key: 'polls', label: 'Polls'},
  {key: 'comments', label: 'Comments'},
  {key: 'reactions', label: 'Reactions'},
  {key: 'votes', label: 'Votes'},
  {key: 'views', label: 'Views'},
  {key: 'conversations', label: 'Chats'},
  {key: 'messages', label: 'Chat messages'}
];

/** What the server's refusals mean on this page. */
const REFUSALS: Partial<Record<ApiErrorCode, string>> = {
  sample_data_busy: 'Sample data is being added or removed. Wait for it to finish.',
  sample_data_exists: 'Sample data is already there. Remove it first.',
  not_found: 'Sample data is turned off on this server.',
  forbidden: 'Only owners can add or remove sample data.'
};

const text = style({font: 'body', color: 'body', margin: 0});

// Metadata and values: Geist Mono at a fixed 12px.
const mono = style({
  ...metaFont(),
  color: 'neutral',
  margin: 0
});

// As wide as the page's form column.
const column = style({display: 'flex', flexDirection: 'column', gap: 16});

const countList = style({
  display: 'grid',
  gridTemplateColumns: {default: ['1fr', '1fr'], sm: ['1fr', '1fr', '1fr', '1fr']},
  gap: 16,
  margin: 0
});

const countLabel = style({font: 'ui', color: 'neutral-subdued'});

const list = style({font: 'body', color: 'body', margin: 0, paddingStart: 24});

/**
 * Sample data, for owners: a realistic, made-up organisation to add, follow while it's being
 * added, and remove again in one go. Everyone else is told only owners can use it, without asking
 * the server.
 */
export function AdminSampleDataPage() {
  const user = useCurrentUser();
  if (!user) return null;
  if (user.orgRole !== 'owner') return <OwnersOnly />;
  return (
    <PageLayout
      title="Sample data"
      description={
        'Fill Beacon with a realistic, made-up organisation to try it out or show it to others, ' +
        'then remove it all in one go.'
      }
      width="form">
      <SampleData />
      <PageSection heading="What’s included">
        <ul className={list}>
          <li>
            People with job titles, departments, cities and reporting lines, most with a placeholder
            photo.
          </li>
          <li>Department, interest and secret groups.</li>
          <li>Posts from the last 30 days, with comments, reactions, polls and views.</li>
          <li>Chats between sample people, and a few with you, some of them unread.</li>
        </ul>
        <p className={text}>
          Sample people can’t sign in, and their email addresses end in{' '}
          <code>@sample.invalid</code>. Everyone in your organisation will see sample people and
          posts until you remove them. Removing sample data deletes everything sample in one go.
        </p>
      </PageSection>
    </PageLayout>
  );
}

function OwnersOnly() {
  return (
    <div className={style({display: 'flex', flexGrow: 1, justifyContent: 'center', padding: 32})}>
      <DocumentTitle page="Sample data" />
      <IllustratedMessage>
        <PageHeading>Only owners can add or remove sample data</PageHeading>
        <Content>
          Ask one of your organisation’s owners if you need sample data added or removed.
        </Content>
        <ButtonGroup>
          <LinkButton href="/admin/people" variant="secondary">
            Manage people
          </LinkButton>
        </ButtonGroup>
      </IllustratedMessage>
    </div>
  );
}

/** Where sample data stands, with what can be done about it now. */
function SampleData() {
  const queryClient = useQueryClient();
  const status = useQuery(sampleDataQuery);
  const orgName = useQuery(setupStatusQuery).data?.orgName ?? 'your organisation';
  const heading = useRef<HTMLHeadingElement>(null);
  const [size, setSize] = useState<SampleDataSize>(300);
  const [failure, setFailure] = useState<{id: number; message: string} | null>(null);

  // How a run ends, seen in the polled status. Not on the first load, which only shows where
  // things stand.
  const state = status.data?.state;
  const previousState = useRef(state);
  useEffect(() => {
    const before = previousState.current;
    previousState.current = state;
    const outcome =
      before === 'adding' && state === 'ready'
        ? 'Sample data added.'
        : before === 'removing' && state === 'none'
          ? 'Sample data removed.'
          : null;
    if (outcome) {
      setFailure(null);
      toast('positive', outcome);
    }
  }, [state]);

  function started(next: SampleDataStatus) {
    setFailure(null);
    queryClient.setQueryData(sampleDataQuery.queryKey, next);
    // The button that was pressed goes away: the heading says what's happening instead.
    heading.current?.focus();
  }

  function refused(error: unknown) {
    const code = problemOf(error)?.code;
    // Someone else started or finished a run, or sample data was turned off: show where it stands.
    if (code === 'sample_data_busy' || code === 'sample_data_exists' || code === 'not_found') {
      void queryClient.invalidateQueries({queryKey: sampleDataQuery.queryKey});
    }
    setFailure(previous => ({id: (previous?.id ?? 0) + 1, message: errorMessage(error, REFUSALS)}));
  }

  const add = useMutation({
    mutationFn: (people: SampleDataSize) => sampleDataApi.add({people}),
    onSuccess: started,
    onError: refused
  });
  const remove = useMutation({
    mutationFn: () => sampleDataApi.remove(),
    onSuccess: started,
    onError: refused
  });

  if (status.isPending) return <ProgressCircle isIndeterminate aria-label="Loading sample data" />;
  if (problemOf(status.error)?.status === 404) return <TurnedOff />;
  if (!status.data) {
    return (
      <IllustratedMessage>
        <Heading level={2}>Sample data couldn’t be loaded</Heading>
        <Content>{errorMessage(status.error, REFUSALS)}</Content>
        <ButtonGroup>
          <Button variant="secondary" onPress={() => void status.refetch()}>
            Try again
          </Button>
        </ButtonGroup>
      </IllustratedMessage>
    );
  }

  const current = status.data;
  return (
    <PageSection heading={HEADINGS[current.state]} headingRef={heading}>
      {failure && (
        <InlineAlert key={failure.id} variant="negative" autoFocus>
          <Content>{failure.message}</Content>
        </InlineAlert>
      )}
      {(current.state === 'adding' || current.state === 'removing') && (
        <Progress status={current} />
      )}
      {current.state === 'ready' && <Added status={current} />}
      {current.state === 'failed' && (
        <InlineAlert variant="negative">
          <Content>{current.message ?? 'Adding or removing sample data didn’t finish.'}</Content>
        </InlineAlert>
      )}
      {current.canRemove && (
        <RemoveSampleData isPending={remove.isPending} onRemove={() => remove.mutate()} />
      )}
      {current.canAdd && (
        <AddSampleData
          orgName={orgName}
          size={size}
          onSizeChange={setSize}
          isPending={add.isPending}
          onAdd={() => add.mutate(size)}
        />
      )}
    </PageSection>
  );
}

function TurnedOff() {
  return (
    <InlineAlert variant="informative">
      <Heading level={2}>Sample data is turned off on this server</Heading>
      <Content>
        To turn it on, set <code>BEACON_SAMPLE_DATA=on</code> in the server’s environment and
        restart it.
      </Content>
    </InlineAlert>
  );
}

/** Progress while adding or removing; the step is announced as it changes. */
function Progress({status}: {status: SampleDataStatus}) {
  const label =
    status.state === 'removing'
      ? 'Deleting sample people, groups and posts'
      : status.step
        ? STEPS[status.step]
        : 'Getting started';
  // The first step is introduced by the heading, which has focus.
  const [firstLabel] = useState(label);
  return (
    <div className={column}>
      <ProgressBar
        label={label}
        value={status.progress ?? 0}
        isIndeterminate={status.progress === null}
        styles={style({width: 'full'})}
      />
      <VisuallyHidden role="status">{label === firstLabel ? '' : label}</VisuallyHidden>
      <p className={text}>It keeps going if you leave this page.</p>
    </div>
  );
}

function Added({status}: {status: SampleDataStatus}) {
  const {counts, finishedAt} = status;
  return (
    <div className={column}>
      {finishedAt && <p className={mono}>{`Added ${formatDateTime(finishedAt)}`}</p>}
      {counts && (
        <dl className={countList}>
          {COUNTS.map(({key, label}) => (
            <div key={key}>
              <dt className={countLabel}>{label}</dt>
              <dd className={mono}>{counts[key].toLocaleString('en-GB')}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function AddSampleData({
  orgName,
  size,
  onSizeChange,
  isPending,
  onAdd
}: {
  orgName: string;
  size: SampleDataSize;
  onSizeChange: (size: SampleDataSize) => void;
  isPending: boolean;
  onAdd: () => void;
}) {
  const people = `${size.toLocaleString('en-GB')} made-up people`;
  return (
    <div className={column}>
      <RadioGroup
        label="Size"
        value={String(size)}
        onChange={value => {
          const chosen = SAMPLE_DATA_SIZES.find(option => String(option) === value);
          if (chosen) onSizeChange(chosen);
        }}>
        {SAMPLE_DATA_SIZES.map(option => (
          <Radio key={option} value={String(option)} description={SIZE_HINTS[option]}>
            {`${option.toLocaleString('en-GB')} people`}
          </Radio>
        ))}
      </RadioGroup>
      <DialogTrigger>
        <Button variant="accent" isPending={isPending}>
          Add sample data
        </Button>
        <AlertDialog
          title="Add sample data?"
          variant="confirmation"
          primaryActionLabel="Add sample data"
          cancelLabel="Cancel"
          onPrimaryAction={onAdd}>
          {`This adds ${people} to ${orgName}, with groups, posts, comments, reactions, polls, ` +
            `views and chats. Everyone in ${orgName} will see them until you remove them.`}
        </AlertDialog>
      </DialogTrigger>
    </div>
  );
}

function RemoveSampleData({isPending, onRemove}: {isPending: boolean; onRemove: () => void}) {
  return (
    <DialogTrigger>
      <Button variant="secondary" isPending={isPending}>
        Remove sample data
      </Button>
      <AlertDialog
        title="Remove sample data?"
        variant="destructive"
        primaryActionLabel="Remove sample data"
        cancelLabel="Cancel"
        onPrimaryAction={onRemove}>
        {'This deletes every sample person and sample group, and everything sample people ' +
          'posted. Nothing real is deleted, except what real people did in sample groups or on ' +
          'sample posts: posts, comments, replies, reactions, votes and views, and memberships ' +
          'of and requests to join sample groups, and one-to-one chats with sample people, with ' +
          'both sides’ messages. Sample people leave other group chats, with their messages. ' +
          'Real posts and comments that mention a sample person stay as they are.'}
      </AlertDialog>
    </DialogTrigger>
  );
}
