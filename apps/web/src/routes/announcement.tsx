import type {AcknowledgementStatus, Announcement} from '@beacon/core';
import {
  AlertDialog,
  Button,
  ButtonGroup,
  Content,
  DialogContainer,
  IllustratedMessage,
  LinkButton,
  Meter,
  ProgressCircle,
  StatusLight,
  Tab,
  TabList,
  TabPanel,
  Tabs
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useNavigate, useParams} from '@tanstack/react-router';
import {useState} from 'react';
import {PAGE_HEADING_ID, PageHeading} from '../app/PageHeading';
import {PageLayout} from '../app/PageLayout';
import {
  announcementKeys,
  announcementQuery,
  announcementsApi,
  storeAnnouncement
} from '../lib/announcements';
import {errorMessage} from '../lib/errors';
import {formatDateTime} from '../lib/format';
import {problemOf} from '../lib/http';
import {postHref} from '../lib/links';
import {toast} from '../lib/toast';
import {PeopleList} from '../posts/engagement/PeopleList';

// Metadata: Geist Mono at a fixed 12px.
const metadata = style({
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  color: 'gray-700',
  margin: 0,
  overflowWrap: 'anywhere'
});

const time = style({
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  color: 'gray-700',
  flexShrink: 0,
  whiteSpace: 'nowrap'
});

const column = style({display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0});
const row = style({display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8});
const body = style({font: 'body', color: 'body', margin: 0});
const panel = style({paddingTop: 16});

const GONE = 'It may have been unpublished, or its post deleted.';

/** The words for acknowledging, or for dismissing when it doesn't ask to be acknowledged. */
function wordsFor({requiresAcknowledgement}: Pick<Announcement, 'requiresAcknowledgement'>) {
  return requiresAcknowledgement
    ? {done: 'Acknowledged', verb: 'acknowledged'}
    : {done: 'Dismissed', verb: 'dismissed'};
}

/**
 * One announcement, for its author and the organisation's owners and admins: how many of its
 * audience have acknowledged it (or dismissed it), who has and who hasn't, and ending or
 * un-publishing it, after asking. Anyone else who can read it is told who can see the report.
 */
export function AnnouncementPage() {
  const {id} = useParams({from: '/shell/announcements/$id'});
  const announcement = useQuery(announcementQuery(id));

  if (announcement.isPending) {
    return (
      <PageLayout title="Announcement" heading="Loading announcement…" isNarrow>
        <ProgressCircle isIndeterminate aria-label="Loading announcement" />
      </PageLayout>
    );
  }
  if (announcement.isError) {
    const notFound = problemOf(announcement.error)?.status === 404;
    return (
      <div className={style({display: 'flex', flexGrow: 1, justifyContent: 'center', padding: 32})}>
        <title>
          {`${notFound ? 'Announcement not found' : 'Announcement unavailable'} · Beacon`}
        </title>
        <IllustratedMessage>
          <PageHeading>
            {notFound
              ? 'This announcement isn’t available'
              : 'This announcement couldn’t be loaded'}
          </PageHeading>
          <Content>{notFound ? GONE : errorMessage(announcement.error)}</Content>
          <ButtonGroup>
            {notFound ? (
              <LinkButton href="/" variant="secondary">
                Go to Home
              </LinkButton>
            ) : (
              <Button variant="secondary" onPress={() => void announcement.refetch()}>
                Try again
              </Button>
            )}
          </ButtonGroup>
        </IllustratedMessage>
      </div>
    );
  }

  const data = announcement.data;
  return (
    <PageLayout
      title={data.title}
      // A long word in a title breaks rather than widening the page.
      heading={<span className={style({overflowWrap: 'anywhere'})}>{data.title}</span>}
      actions={<Actions announcement={data} />}
      isNarrow>
      <Summary announcement={data} />
      {data.report ? (
        <Report announcement={data} report={data.report} />
      ) : (
        <div className={column}>
          <p className={body}>
            Only its author and your organisation’s owners and admins can see who has acknowledged
            it.
          </p>
          <Links announcement={data} />
        </div>
      )}
    </PageLayout>
  );
}

/** Live or ended, who published it where, and when. */
function Summary({announcement}: {announcement: Announcement}) {
  const {author, group, publishedAt, endedAt} = announcement;
  return (
    <div className={style({display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0})}>
      <StatusLight variant={endedAt ? 'neutral' : 'positive'}>
        {endedAt ? 'Ended' : 'Live'}
      </StatusLight>
      <p className={metadata}>
        {`Published by ${author.displayName} in ${group.name}, `}
        <time dateTime={publishedAt}>{formatDateTime(publishedAt)}</time>
      </p>
      {endedAt && (
        <p className={metadata}>
          <time dateTime={endedAt}>{`Ended ${formatDateTime(endedAt)}`}</time>
        </p>
      )}
    </div>
  );
}

/** The post, and for owners and admins (who may un-publish) the list of announcements in Admin. */
function Links({announcement}: {announcement: Announcement}) {
  return (
    <div className={row}>
      <LinkButton href={postHref(announcement.postId)} variant="secondary">
        Open the post
      </LinkButton>
      {announcement.viewer.canUnpublish && (
        <LinkButton href="/admin/announcements" variant="secondary">
          All announcements
        </LinkButton>
      )}
    </div>
  );
}

/** How many have acknowledged it, then who has and who hasn't, a tab each. */
function Report({
  announcement,
  report
}: {
  announcement: Announcement;
  report: NonNullable<Announcement['report']>;
}) {
  const {done, verb} = wordsFor(announcement);
  const waiting = Math.max(0, report.audience - report.acknowledged);
  const list = (status: AcknowledgementStatus) => (
    <PeopleList
      label={
        status === 'acknowledged'
          ? `People who have ${verb} it`
          : `People who haven’t ${verb} it yet`
      }
      queryKey={announcementKeys.acknowledgements(announcement.id, status)}
      fetchPage={(cursor, signal) =>
        announcementsApi.acknowledgements(announcement.id, status, {cursor}, signal)
      }
      person={entry => entry.user}
      detail={entry =>
        entry.acknowledgedAt && (
          <time dateTime={entry.acknowledgedAt} className={time}>
            {formatDateTime(entry.acknowledgedAt)}
          </time>
        )
      }
      empty={
        status === 'acknowledged'
          ? `Nobody has ${verb} it yet.`
          : report.audience === 0
            ? 'Nobody else is in its audience yet.'
            : `Everyone has ${verb} it.`
      }
    />
  );
  return (
    <div className={column}>
      <Meter
        label={done}
        value={report.acknowledged}
        maxValue={Math.max(report.audience, 1)}
        valueLabel={`${report.acknowledged} of ${report.audience}`}
        styles={style({width: 'full', maxWidth: 480})}
      />
      <Links announcement={announcement} />
      <Tabs aria-label={`Who has ${verb} it`}>
        <TabList>
          <Tab id="acknowledged">{`${done} (${report.acknowledged})`}</Tab>
          <Tab id="pending">{`Not yet (${waiting})`}</Tab>
        </TabList>
        <TabPanel id="acknowledged">
          <div className={panel}>{list('acknowledged')}</div>
        </TabPanel>
        <TabPanel id="pending">
          <div className={panel}>{list('pending')}</div>
        </TabPanel>
      </Tabs>
    </div>
  );
}

/** Ending and un-publishing, as the server allows, each after asking. */
function Actions({announcement}: {announcement: Announcement}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState<'end' | 'unpublish' | null>(null);

  const end = useMutation({
    mutationFn: () => announcementsApi.end(announcement.id),
    onSuccess: ended => {
      storeAnnouncement(queryClient, ended);
      void queryClient.invalidateQueries({queryKey: announcementKeys.pending()});
      void queryClient.invalidateQueries({queryKey: announcementKeys.list()});
      toast('positive', 'Announcement ended.');
      // The button goes with it: focus goes to the heading.
      requestAnimationFrame(() => document.getElementById(PAGE_HEADING_ID)?.focus());
    },
    onError: error =>
      toast(
        'negative',
        `The announcement wasn’t ended. ${errorMessage(error, {not_found: GONE})}`
      )
  });

  const unpublish = useMutation({
    mutationFn: () => announcementsApi.unpublish(announcement.id),
    onSuccess: () => {
      void navigate({to: '/admin/announcements', replace: true});
      queryClient.removeQueries({queryKey: announcementKeys.detail(announcement.id)});
      void queryClient.invalidateQueries({queryKey: announcementKeys.all});
      toast('positive', 'Announcement unpublished.');
    },
    onError: error =>
      toast(
        'negative',
        `The announcement wasn’t unpublished. ${errorMessage(error, {not_found: GONE})}`
      )
  });

  const {canEnd, canUnpublish} = announcement.viewer;
  if (!canEnd && !canUnpublish) return null;
  return (
    <div className={row}>
      {canEnd && (
        <Button variant="secondary" isPending={end.isPending} onPress={() => setConfirming('end')}>
          End announcement…
        </Button>
      )}
      {canUnpublish && (
        <Button
          variant="secondary"
          isPending={unpublish.isPending}
          onPress={() => setConfirming('unpublish')}>
          Unpublish…
        </Button>
      )}
      <DialogContainer onDismiss={() => setConfirming(null)}>
        {confirming === 'end' && (
          <AlertDialog
            title="End this announcement?"
            variant="confirmation"
            primaryActionLabel="End announcement"
            cancelLabel="Cancel"
            onPrimaryAction={() => end.mutate()}>
            It will be unpinned for everyone, and nobody else can acknowledge it. The post stays,
            and so does this report.
          </AlertDialog>
        )}
        {confirming === 'unpublish' && (
          <AlertDialog
            title="Unpublish this announcement?"
            variant="destructive"
            primaryActionLabel="Unpublish"
            cancelLabel="Cancel"
            onPrimaryAction={() => unpublish.mutate()}>
            It will be unpinned for everyone, and its report will be gone. The post stays as an
            ordinary post, which you can publish again; acknowledgements would start afresh.
          </AlertDialog>
        )}
      </DialogContainer>
    </div>
  );
}
