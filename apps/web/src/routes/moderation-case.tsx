import {
  type CaseReport,
  type CaseResolution,
  type LiveState,
  type ModerationCase,
  type ModerationPlace,
  REPORT_REASON_LABELS,
  type ReportedContentKind
} from '@beacon/core';
import {
  Breadcrumb,
  Breadcrumbs,
  Button,
  ButtonGroup,
  Content,
  Disclosure,
  DisclosurePanel,
  DisclosureTitle,
  IllustratedMessage,
  Link,
  LinkButton,
  ProgressCircle,
  StatusLight
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useParams} from '@tanstack/react-router';
import {type ReactNode, type RefObject, useEffect, useId, useRef} from 'react';
import {DocumentTitle} from '../app/DocumentTitle';
import {PageHeading} from '../app/PageHeading';
import {PageLayout} from '../app/PageLayout';
import {errorMessage} from '../lib/errors';
import {formatDateTime, plural} from '../lib/format';
import {problemOf} from '../lib/http';
import {groupHref, personHref} from '../lib/links';
import {
  CASE_GONE_MESSAGE,
  LIVE_STATE_LABELS,
  liveContentHref,
  OUTCOME_LABELS,
  placeLabel,
  useModerationCase
} from '../lib/moderation';
import {roleLine} from '../lib/people';
import {CaseDecision} from '../moderation/CaseDecision';
import {ReasonBadges} from '../moderation/caseLabels';
import {CaseSnapshot} from '../moderation/CaseSnapshot';
import {breadcrumbsBox} from '../ui/breadcrumbs';
import {measure} from '../ui/layout' with {type: 'macro'};
import {metaFont} from '../ui/meta' with {type: 'macro'};

const header = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'end',
  justifyContent: 'space-between',
  gap: 16
});

const heading = style({font: 'heading-xl', color: 'heading', margin: 0});

// Metadata: Geist Mono at a fixed 12px.
const meta = style({...metaFont(), color: 'gray-700', margin: 0, marginTop: 8});

const facts = style({
  display: 'grid',
  gridTemplateColumns: ['auto', '1fr'],
  columnGap: 16,
  rowGap: 8,
  margin: 0,
  font: 'body'
});
const factName = style({font: 'body', fontWeight: 'bold', color: 'neutral', margin: 0});
const factValue = style({font: 'body', color: 'neutral', margin: 0, minWidth: 0});

const factLine = style({...metaFont(), color: 'gray-700', display: 'block'});

// Someone's own words: as they wrote them, line breaks kept, in their direction; long words break.
// At the readable measure, however wide the side column grows.
const note = style({
  font: 'body',
  color: 'body',
  margin: 0,
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
  ...measure()
});

const reportList = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 16,
  margin: 0,
  padding: 0,
  listStyleType: 'none'
});

const reportItem = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  paddingBottom: 16,
  borderBottomWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-200',
  borderTopWidth: 0,
  borderStartWidth: 0,
  borderEndWidth: 0
});

// The reporter's name is an inline S2 link and the reason a bare span: both take their type from
// this line, so it sets it (without it, the browser's default serif showed through).
const reportHead = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'baseline',
  gap: 8,
  font: 'body'
});

const reportMeta = style({...metaFont(), color: 'gray-700'});

const section = style({display: 'flex', flexDirection: 'column', gap: 16});

const sectionHeading = style({font: 'title-lg', color: 'heading', margin: 0});

const sectionDescription = style({font: 'body', color: 'body', margin: 0, marginTop: 8});

const earlier = style({display: 'flex', flexDirection: 'column', gap: 24});

const earlierHeading = style({font: 'title', color: 'heading', margin: 0});

const CASE_TITLES: Readonly<Record<ReportedContentKind, string>> = {
  post: 'Report about a post',
  comment: 'Report about a comment',
  message: 'Report about a chat message'
};

/** A live state's colour: always with its label (never colour alone). */
const LIVE_STATE_VARIANTS = {
  visible: 'informative',
  edited: 'notice',
  deleted: 'neutral',
  removed: 'negative',
  gone: 'neutral'
} as const satisfies Record<LiveState, string>;

/**
 * One moderation case (Eltanin), for its moderators: what was reported, as it was (and earlier
 * versions on request), who wrote it and where, what became of it, the reasons and who reported it
 * with their notes. An open case can be dismissed or its content removed; a resolved one says how,
 * by whom, when, and the note. A case the reader doesn't moderate, or about something they wrote,
 * is not found.
 */
export function ModerationCasePage() {
  const {caseId} = useParams({from: '/shell/reports/moderation/$caseId'});
  const query = useModerationCase(caseId);

  // A case once loaded stays on screen even when fetching it again fails (after someone else
  // decided it first, say): the error shows only when there's no case, so a decision being written
  // isn't lost.
  if (query.data) return <CaseView moderationCase={query.data} />;
  if (query.isPending) {
    return (
      <PageLayout title="Report" heading="Loading report…">
        <ProgressCircle isIndeterminate aria-label="Loading report" />
      </PageLayout>
    );
  }
  const notFound = problemOf(query.error)?.status === 404;
  return (
    <div className={style({display: 'flex', flexGrow: 1, justifyContent: 'center', padding: 32})}>
      <DocumentTitle page={notFound ? 'Report not found' : 'Report unavailable'} />
      <IllustratedMessage>
        <PageHeading>
          {notFound ? 'This report isn’t available' : 'This report couldn’t be loaded'}
        </PageHeading>
        <Content>{notFound ? CASE_GONE_MESSAGE : errorMessage(query.error)}</Content>
        <ButtonGroup>
          {notFound ? (
            <LinkButton href="/moderation" variant="secondary">
              Go to Reports
            </LinkButton>
          ) : (
            <Button variant="secondary" onPress={() => void query.refetch()}>
              Try again
            </Button>
          )}
        </ButtonGroup>
      </IllustratedMessage>
    </div>
  );
}

function CaseView({moderationCase}: {moderationCase: ModerationCase}) {
  const {contentKind, status, resolution, snapshots, live} = moderationCase;
  const title = CASE_TITLES[contentKind];
  const latest = snapshots.at(-1);
  const older = snapshots.slice(0, -1).reverse();
  const openHref = liveContentHref(contentKind, live);

  // Once decided (here, or by someone else first), the buttons go: focus moves to the decision,
  // unless the reader has moved it elsewhere meanwhile.
  const decisionHeading = useRef<HTMLHeadingElement>(null);
  const wasOpen = useRef(status === 'open');
  useEffect(() => {
    if (wasOpen.current && status === 'resolved') {
      const active = document.activeElement;
      if (!active || active === document.body || !active.isConnected) {
        decisionHeading.current?.focus();
      }
    }
    wasOpen.current = status === 'open';
  }, [status]);

  // The page's heading block with the case's metadata under its heading (in Geist Mono, so not
  // PageLayout's description), and the decision's buttons beside it.
  const caseHeader = (
    <div className={header}>
      <div>
        <PageHeading styles={heading}>{title}</PageHeading>
        <p className={meta}>
          <time dateTime={moderationCase.openedAt}>
            {`Opened ${formatDateTime(moderationCase.openedAt)}`}
          </time>
          {` · ${plural(moderationCase.reportCount, 'report', 'reports')}`}
        </p>
      </div>
      {status === 'open' && <CaseDecision moderationCase={moderationCase} />}
    </div>
  );

  // What was reported is the main column; beside it from 1280px, and after it below (these parts
  // are nowhere else), the decision, the reasons and who reported it.
  return (
    <PageLayout
      title={title}
      breadcrumbs={
        <nav aria-label="Breadcrumbs" className={breadcrumbsBox}>
          <Breadcrumbs size="M">
            <Breadcrumb id="reports" href="/moderation">
              Reports
            </Breadcrumb>
            <Breadcrumb id="case">{title}</Breadcrumb>
          </Breadcrumbs>
        </nav>
      }
      header={caseHeader}
      aside={
        <>
          {resolution && (
            <Section heading="Decision" headingRef={decisionHeading}>
              <Decision resolution={resolution} />
            </Section>
          )}
          <Section heading="Reasons">
            <ReasonBadges reasons={moderationCase.reasons} />
          </Section>
          <Section heading="Who reported it" description={shownReports(moderationCase)}>
            <ul className={reportList}>
              {moderationCase.reports.map(report => (
                <ReportItem key={report.id} report={report} latestSnapshotId={latest?.id} />
              ))}
            </ul>
          </Section>
        </>
      }
      asideLabel="Decision and reports"
      narrowAside="stack">
      <Section heading="What was reported">
        <dl className={facts}>
          <dt className={factName}>Author</dt>
          <dd className={factValue}>
            <Link href={personHref(moderationCase.author.id)}>
              {moderationCase.author.displayName}
            </Link>
            {roleLine(moderationCase.author) && (
              <span className={factLine}>{roleLine(moderationCase.author)}</span>
            )}
          </dd>
          <dt className={factName}>Where</dt>
          <dd className={factValue}>
            <Place place={moderationCase.place} />
          </dd>
          <dt className={factName}>Now</dt>
          <dd className={factValue}>
            <StatusLight variant={LIVE_STATE_VARIANTS[live.state]}>
              {LIVE_STATE_LABELS[live.state]}
            </StatusLight>
            {live.state === 'edited' && live.editedAt && (
              <time dateTime={live.editedAt} className={factLine}>
                {`Edited ${formatDateTime(live.editedAt)}`}
              </time>
            )}
          </dd>
        </dl>
        {latest && <CaseSnapshot snapshot={latest} />}
        {openHref && (
          <div>
            <LinkButton href={openHref} variant="secondary">
              {contentKind === 'comment' ? 'Open the comment' : 'Open the post'}
            </LinkButton>
          </div>
        )}
        {older.length > 0 && (
          <Disclosure isQuiet>
            <DisclosureTitle level={3}>{`Earlier versions (${older.length})`}</DisclosureTitle>
            <DisclosurePanel>
              <div className={earlier}>
                {older.map(snapshot => (
                  <section key={snapshot.id}>
                    <h4 className={earlierHeading}>{versionLabel(snapshot.takenAt)}</h4>
                    <CaseSnapshot snapshot={snapshot} />
                  </section>
                ))}
              </div>
            </DisclosurePanel>
          </Disclosure>
        )}
      </Section>
    </PageLayout>
  );
}

/**
 * A part of the case with a level-2 heading, as PageLayout's `PageSection`, named by its heading
 * so screen readers can move between the parts as regions. With `headingRef`, the heading can take
 * focus (outside the tab order).
 */
function Section({
  heading: headingText,
  description,
  headingRef,
  children
}: {
  heading: string;
  description?: string;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={section}>
      <div>
        <h2
          id={id}
          ref={headingRef}
          tabIndex={headingRef ? -1 : undefined}
          className={sectionHeading}>
          {headingText}
        </h2>
        {description && <p className={sectionDescription}>{description}</p>}
      </div>
      {children}
    </section>
  );
}

/** When a case has more reports than it lists (the newest 200), how many it shows. */
function shownReports({reports, reportCount}: ModerationCase): string | undefined {
  if (reportCount <= reports.length) return undefined;
  return `The newest ${reports.length} of ${reportCount} reports.`;
}

function versionLabel(takenAt: string): string {
  return `As reported ${formatDateTime(takenAt)}`;
}

/** Where the item is: its group, linked while the reader can see it; never a deleted group. */
function Place({place}: {place: ModerationPlace}): ReactNode {
  if (place.kind === 'group' && place.group) {
    return <Link href={groupHref(place.group.id)}>{place.group.name}</Link>;
  }
  return placeLabel(place);
}

/** How a case was decided, by whom and when, and the note. */
function Decision({resolution}: {resolution: CaseResolution}) {
  return (
    <dl className={facts}>
      <dt className={factName}>Outcome</dt>
      <dd className={factValue}>{OUTCOME_LABELS[resolution.outcome]}</dd>
      <dt className={factName}>By</dt>
      <dd className={factValue}>
        <Link href={personHref(resolution.resolvedBy.id)}>{resolution.resolvedBy.displayName}</Link>
      </dd>
      <dt className={factName}>When</dt>
      <dd className={factValue}>
        <time dateTime={resolution.resolvedAt}>{formatDateTime(resolution.resolvedAt)}</time>
      </dd>
      <dt className={factName}>Note</dt>
      <dd className={factValue}>
        {resolution.note ? (
          <p dir="auto" className={note}>
            {resolution.note}
          </p>
        ) : (
          'No note'
        )}
      </dd>
    </dl>
  );
}

/** One report: who, why, when, and their note, as text. */
function ReportItem({report, latestSnapshotId}: {report: CaseReport; latestSnapshotId?: string}) {
  return (
    <li className={reportItem}>
      <div className={reportHead}>
        <Link href={personHref(report.reporter.id)}>{report.reporter.displayName}</Link>
        <span>{REPORT_REASON_LABELS[report.reason]}</span>
      </div>
      <span className={reportMeta}>
        <time dateTime={report.createdAt}>{formatDateTime(report.createdAt)}</time>
        {latestSnapshotId && report.snapshotId !== latestSnapshotId && ' · An earlier version'}
      </span>
      {report.note && (
        <p dir="auto" className={note}>
          {report.note}
        </p>
      )}
    </li>
  );
}
