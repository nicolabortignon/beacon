import type {CaseStatus, ModerationCaseSummary} from '@beacon/core';
import {
  Button,
  ButtonGroup,
  Cell,
  Column,
  Content,
  Heading,
  IllustratedMessage,
  InlineAlert,
  Row,
  TableBody,
  TableHeader,
  TableView
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useRef} from 'react';
import {errorMessage} from '../lib/errors';
import {formatRelativeTime} from '../lib/format';
import {caseHref, OUTCOME_LABELS, placeLabel, type useModerationCases} from '../lib/moderation';
import {useShowMore} from '../lib/useShowMore';
import {metaFont} from '../ui/meta' with {type: 'macro'};
import {tableHeight} from '../ui/table';
import {useNow} from '../ui/useNow';
import {CaseWhat, caseName, ReasonBadges} from './caseLabels';

// Counts and times are values: Geist Mono at a fixed 12px.
const mono = style({...metaFont(), color: 'gray-700'});

const decided = style({display: 'flex', flexDirection: 'column', gap: 2});

// The table scrolls sideways inside its own region where its columns don't fit, never the page.
// Its columns' least widths (716px before) once outgrew the 704px inside the page's padding at
// 1024px, and the table pushed into that padding rather than scrolling. Inline-size containment
// keeps the region's width from depending on the table's, whatever sizes the boxes around it; and
// the columns' least widths now add up to 686px, which fits at 1024px even beside a classic
// scrollbar and inside the table's border (704 less 16 and 2).
const tableRegion = style({minWidth: 0, width: 'full', contain: 'inline-size'});

const TABLE_LABELS: Readonly<Record<CaseStatus, string>> = {
  open: 'Open reports',
  resolved: 'Resolved reports'
};

/**
 * The queue's cases of one status in an S2 table: what was reported, where, the reasons, how many
 * reports, and when it opened (or how and when it was decided). Each row is a link to its case,
 * named by its first column; nothing inside a row is a link of its own, so arrowing down the table
 * goes case by case. It grows with its rows, and "Show more reports" loads the next page
 * (`useShowMore`).
 */
export function CaseTable({
  status,
  cases
}: {
  status: CaseStatus;
  cases: ReturnType<typeof useModerationCases>;
}) {
  const items = cases.data?.pages.flatMap(page => page.items) ?? [];
  const area = useRef<HTMLDivElement>(null);
  const {showMore, controls} = useShowMore(cases, items, area);
  const now = useNow();

  if (cases.isError && items.length === 0) {
    return (
      <IllustratedMessage styles={style({marginY: 32})}>
        <Heading>Reports couldn’t be loaded</Heading>
        <Content>{errorMessage(cases.error)}</Content>
        <ButtonGroup>
          <Button variant="secondary" onPress={() => void cases.refetch()}>
            Try again
          </Button>
        </ButtonGroup>
      </IllustratedMessage>
    );
  }

  return (
    <>
      <div ref={area} className={tableRegion}>
        {/* No `onLoadMore` and no height: the table grows, and "Show more" loads (useShowMore).
            Without rows it has one, for its empty state (ui/table.ts). */}
        <TableView
          aria-label={TABLE_LABELS[status]}
          styles={tableHeight(items.length)}
          overflowMode="wrap"
          loadingState={cases.isPending ? 'loading' : 'idle'}>
          {/* Weighted, so the page's extra width goes to what was reported; the short columns
              stop at a width that holds their values. Reasons keeps 208px, which holds the
              longest, "Harassment or bullying", on one line: an S2 badge's label broke in two at
              160px. What, Where and the date gave way for it at 1024px; the last two wrap (a
              date as "12 minutes" over "ago"). */}
          <TableHeader>
            <Column isRowHeader defaultWidth="3fr" minWidth={174}>
              What
            </Column>
            <Column defaultWidth="1fr" minWidth={104} maxWidth={240}>
              Where
            </Column>
            <Column defaultWidth="1fr" minWidth={208} maxWidth={320}>
              Reasons
            </Column>
            <Column width={96} align="end">
              Reports
            </Column>
            <Column defaultWidth="1fr" minWidth={104} maxWidth={200}>
              {status === 'open' ? 'Opened' : 'Resolved'}
            </Column>
          </TableHeader>
          <TableBody
            items={items}
            renderEmptyState={() =>
              status === 'open' ? (
                <IllustratedMessage>
                  <Heading>No open reports</Heading>
                  <Content>When someone reports something you moderate, it appears here.</Content>
                </IllustratedMessage>
              ) : (
                <IllustratedMessage>
                  <Heading>No resolved reports yet</Heading>
                  <Content>Reports that you and the other moderators decide appear here.</Content>
                </IllustratedMessage>
              )
            }>
            {item => (
              <Row id={item.id} href={caseHref(item.id)} textValue={caseName(item)}>
                <Cell>
                  <CaseWhat content={item} />
                </Cell>
                <Cell>{placeLabel(item.place)}</Cell>
                <Cell>
                  <ReasonBadges reasons={item.reasons} />
                </Cell>
                <Cell align="end">
                  <span className={mono}>{item.reportCount}</span>
                </Cell>
                <Cell>
                  <When item={item} now={now} />
                </Cell>
              </Row>
            )}
          </TableBody>
        </TableView>
      </div>
      {cases.hasNextPage && (
        <div ref={controls}>
          {cases.isFetchNextPageError ? (
            <InlineAlert variant="negative">
              <Heading>More reports couldn’t be loaded</Heading>
              <Content>
                {errorMessage(cases.error)}{' '}
                <Button variant="secondary" isPending={cases.isFetchingNextPage} onPress={showMore}>
                  Try again
                </Button>
              </Content>
            </InlineAlert>
          ) : (
            <Button variant="secondary" isPending={cases.isFetchingNextPage} onPress={showMore}>
              Show more reports
            </Button>
          )}
        </div>
      )}
    </>
  );
}

/** When an open case opened; how and when a resolved one was decided ("Removed", "2 hours ago"). */
function When({item, now}: {item: ModerationCaseSummary; now: number}) {
  const {resolution} = item;
  if (!resolution) {
    return (
      <time dateTime={item.openedAt} className={mono}>
        {formatRelativeTime(item.openedAt, now)}
      </time>
    );
  }
  return (
    <span className={decided}>
      <span>{OUTCOME_LABELS[resolution.outcome]}</span>{' '}
      <time dateTime={resolution.resolvedAt} className={mono}>
        {formatRelativeTime(resolution.resolvedAt, now)}
      </time>
    </span>
  );
}
