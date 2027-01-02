import type {ImportOutcome, ImportRow} from '@beacon/core';
import {
  Button,
  Cell,
  Column,
  Content,
  Heading,
  IllustratedMessage,
  Row,
  StatusLight,
  TableBody,
  TableHeader,
  TableView
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useState} from 'react';
import {COLUMN_LABELS, OUTCOME_LABELS} from '../lib/peopleImport';
import {metaFont} from '../ui/meta' with {type: 'macro'};
import {tableHeight} from '../ui/table';

/** Rows shown at a time: the table has no height (layout rule 1), so it grows by pages. */
export const IMPORT_ROWS_PAGE = 100;

const OUTCOME_LIGHTS: Record<ImportOutcome, 'informative' | 'notice' | 'neutral' | 'negative'> = {
  create: 'informative',
  update: 'notice',
  unchanged: 'neutral',
  problem: 'negative'
};

// Line numbers are values: Geist Mono at 12px. `color` comes after `font`, which sets one too.
const mono = style({...metaFont(), color: 'gray-700'});
const email = style({overflowWrap: 'anywhere'});
const details = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  margin: 0,
  padding: 0,
  listStyleType: 'none'
});
const problemLine = style({font: 'body', color: 'negative'});
const detailLine = style({font: 'body', color: 'body'});
// The table scrolls sideways inside its own region where its columns don't fit (at 1024px and
// on phones), never the page. Inline-size containment keeps the region's width from depending on
// the table's, whatever sizes the boxes around it.
const region = style({minWidth: 0, width: 'full', contain: 'inline-size'});
const more = style({marginTop: 16});

/**
 * What a row says about itself, as lines: its problems, or what importing it does; then notes.
 * A row with problems shows only those, as nothing of it is imported until they're fixed.
 */
export function rowDetails(row: ImportRow): {text: string; isProblem: boolean}[] {
  const lines = row.problems.map(problem => ({
    text: problem.column ? `${COLUMN_LABELS[problem.column]}: ${problem.message}` : problem.message,
    isProblem: true
  }));
  if (row.outcome === 'problem') return lines;
  const fields = row.changes.map(column => COLUMN_LABELS[column].toLowerCase());
  if (fields.length > 0) {
    const verb = row.outcome === 'create' ? 'Sets' : 'Changes';
    lines.push({text: `${verb} ${fields.join(', ')}`, isProblem: false});
  }
  if (row.newLink) {
    lines.push({
      text: row.outcome === 'create' ? 'Gets an invite link' : 'Gets a new invite link',
      isProblem: false
    });
  }
  for (const note of row.notes) lines.push({text: note, isProblem: false});
  return lines;
}

/**
 * The rows of an imported file and what happens to each, a page at a time: line, email, name,
 * result (a status light with its word) and details.
 */
export function ImportRows({rows, label}: {rows: ImportRow[]; label: string}) {
  const [shown, setShown] = useState(IMPORT_ROWS_PAGE);
  const items = rows.slice(0, shown).map(row => ({...row, id: row.line}));
  return (
    <div className={region}>
      <TableView aria-label={label} styles={tableHeight(items.length)} overflowMode="wrap">
        {/* Weighted, so a wide page's extra width goes to what happens to each row, then to the
            addresses; a name stops at 320px, and the line and result keep their own widths. */}
        <TableHeader>
          {/* Its minimum too: React Aria's columns are at least 75px unless told otherwise. */}
          <Column width={64} minWidth={64}>
            Line
          </Column>
          <Column isRowHeader minWidth={200} defaultWidth="2fr">
            Email
          </Column>
          <Column minWidth={140} defaultWidth="1fr" maxWidth={320}>
            Name
          </Column>
          <Column width={128}>Result</Column>
          <Column minWidth={240} defaultWidth="3fr">
            Details
          </Column>
        </TableHeader>
        <TableBody
          items={items}
          renderEmptyState={() => (
            <IllustratedMessage>
              <Heading>No rows to show</Heading>
              <Content>Choose another kind of row to see.</Content>
            </IllustratedMessage>
          )}>
          {row => (
            <Row id={row.id}>
              <Cell>
                <span className={mono}>{row.line}</span>
              </Cell>
              <Cell>
                <span className={email}>{row.email || 'No email address'}</span>
              </Cell>
              <Cell>{row.name ?? ''}</Cell>
              <Cell>
                <StatusLight variant={OUTCOME_LIGHTS[row.outcome]}>
                  {OUTCOME_LABELS[row.outcome]}
                </StatusLight>
              </Cell>
              <Cell>
                <ul className={details}>
                  {rowDetails(row).map((line, index) => (
                    <li key={index} className={line.isProblem ? problemLine : detailLine}>
                      {line.text}
                    </li>
                  ))}
                </ul>
              </Cell>
            </Row>
          )}
        </TableBody>
      </TableView>
      {rows.length > shown && (
        <div className={more}>
          <Button variant="secondary" onPress={() => setShown(count => count + IMPORT_ROWS_PAGE)}>
            {`Show more rows (${(rows.length - shown).toLocaleString('en-GB')} more)`}
          </Button>
        </div>
      )}
    </div>
  );
}
