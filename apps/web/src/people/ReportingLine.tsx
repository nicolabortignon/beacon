import {
  managersFromChain,
  moreManagersLabel,
  reportingLineRows,
  type UserProfile,
  type UserSummary
} from '@beacon/core';
import {Button, Content, Heading, InlineAlert} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useQuery} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';
import {errorMessage} from '../lib/errors';
import {problemOf} from '../lib/http';
import {orgChartChainQuery} from './orgChartApi';
import {PersonLink} from './PersonLink';

const list = style({
  listStyleType: 'none',
  margin: 0,
  padding: 0,
  display: 'flex',
  flexDirection: 'column'
});

const row = style({display: 'flex', flexDirection: 'column', alignItems: 'start', gap: 4});

// Joins each manager to the one above, under the centre of their 32px initials. Decorative.
const connector = style({
  display: 'block',
  width: '[2px]',
  height: 12,
  marginStart: '[15px]',
  backgroundColor: 'gray-300'
});

const muted = style({font: 'body', color: 'gray-700', margin: 0});

/**
 * Who a person reports to, from the top of the organisation down to their direct manager. The
 * direct manager, which the profile carries, shows at once; the rest of the chain (Markab's
 * `GET /org-chart/{id}/chain`) fills in above when it arrives. Long lines collapse to the top, a
 * "Show N more managers" button, and the two nearest.
 */
export function ReportingLine({person}: {person: UserProfile}) {
  const {manager} = person;
  const chain = useQuery({
    ...orgChartChainQuery(person.id),
    enabled: manager !== null && person.status === 'active'
  });
  const [isExpanded, setExpanded] = useState(false);
  const [focusRevealed, setFocusRevealed] = useState(false);
  const listRef = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (!focusRevealed) return;
    setFocusRevealed(false);
    // The first manager the button revealed: the one under the top.
    listRef.current?.querySelectorAll('a')[1]?.focus();
  }, [focusRevealed]);

  if (manager === null) return <p className={muted}>No manager set.</p>;

  const fromChain = chain.data ? managersFromChain(chain.data.people, person.id) : null;
  const managers: UserSummary[] = fromChain?.length ? fromChain : [manager];
  // A 404 means they left meanwhile: the direct manager is all there is to show.
  const failed = chain.isError && problemOf(chain.error)?.status !== 404;
  return (
    <>
      <ol ref={listRef} aria-label="Reports to, from the top" className={list}>
        {reportingLineRows(managers, isExpanded).map((item, index) => (
          <li key={item.kind === 'person' ? item.person.id : 'more'} className={row}>
            {index > 0 && <span aria-hidden="true" className={connector} />}
            {item.kind === 'person' ? (
              <PersonLink person={item.person} />
            ) : (
              <Button
                variant="secondary"
                size="S"
                onPress={() => {
                  setExpanded(true);
                  setFocusRevealed(true);
                }}>
                {moreManagersLabel(item.count)}
              </Button>
            )}
          </li>
        ))}
      </ol>
      {failed && (
        <InlineAlert variant="notice">
          <Heading>The rest of the reporting line couldn’t be loaded</Heading>
          <Content>
            {errorMessage(chain.error)}{' '}
            <Button
              variant="secondary"
              size="S"
              isPending={chain.isFetching}
              onPress={() => void chain.refetch()}>
              Try again
            </Button>
          </Content>
        </InlineAlert>
      )}
    </>
  );
}
