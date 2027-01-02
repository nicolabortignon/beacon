import type {Page, UserSummary} from '@beacon/core';
import {Button, Content, Heading, InlineAlert, Link, ProgressCircle} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {type QueryKey, useInfiniteQuery} from '@tanstack/react-query';
import {type ReactNode, useRef} from 'react';
import {errorMessage} from '../../lib/errors';
import {personHref} from '../../lib/links';
import {roleLine} from '../../lib/people';
import {useListShowMore} from '../../lib/useListShowMore';
import {PersonAvatar} from '../../ui/PersonAvatar';
import {metadataText} from './styles';

const list = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  margin: 0,
  padding: 0,
  listStyleType: 'none'
});

const row = style({display: 'flex', alignItems: 'center', gap: 12});

const who = style({display: 'flex', flexDirection: 'column', flexGrow: 1, minWidth: 0});

const column = style({display: 'flex', flexDirection: 'column', alignItems: 'start', gap: 16});

export interface PeopleListProps<T> {
  /** The list's accessible name: "People who reacted". */
  label: string;
  queryKey: QueryKey;
  /** One page of the list, from `cursor` (null: the first). */
  fetchPage: (cursor: string | null, signal: AbortSignal) => Promise<Page<T>>;
  person: (item: T) => UserSummary;
  /** What goes at the end of each row: a reaction, or when. */
  detail?: (item: T) => ReactNode;
  /** Said when the list is empty. */
  empty: string;
}

/**
 * People, a page at a time, for the engagement dialogs (who reacted, who has seen a post, who
 * voted) and an announcement's report: each with their name, linked to their profile, and role.
 * After "Show more", focus moves to the first new person (see useListShowMore).
 */
export function PeopleList<T>({label, queryKey, fetchPage, person, detail, empty}: PeopleListProps<T>) {
  const people = useInfiniteQuery({
    queryKey,
    queryFn: ({pageParam, signal}) => fetchPage(pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: page => page.nextCursor
  });
  const listRef = useRef<HTMLUListElement>(null);
  const {showMore, controls} = useListShowMore(people, listRef);

  if (people.isPending) {
    return <ProgressCircle isIndeterminate aria-label={`Loading ${label.toLowerCase()}`} />;
  }
  if (people.isError && !people.data) {
    return (
      <InlineAlert variant="negative">
        <Heading>This list couldn’t be loaded</Heading>
        <Content>
          {errorMessage(people.error)}{' '}
          <Button variant="secondary" onPress={() => void people.refetch()}>
            Try again
          </Button>
        </Content>
      </InlineAlert>
    );
  }
  const items = people.data.pages.flatMap(page => page.items);
  if (items.length === 0) return <p className={style({margin: 0, font: 'body'})}>{empty}</p>;
  return (
    <div className={column}>
      <ul ref={listRef} aria-label={label} className={list}>
        {items.map((item, index) => {
          const {id, displayName, jobTitle, department, photo} = person(item);
          const role = roleLine({jobTitle, department});
          return (
            <li key={`${id}:${index}`} className={row}>
              <PersonAvatar name={displayName} id={id} photo={photo} />
              <span className={who}>
                <Link href={personHref(id)} isStandalone isQuiet>
                  {displayName}
                </Link>
                {role && <span className={metadataText}>{role}</span>}
              </span>
              {detail?.(item)}
            </li>
          );
        })}
      </ul>
      {people.hasNextPage && (
        <div ref={controls}>
          <Button variant="secondary" isPending={people.isFetchingNextPage} onPress={showMore}>
            Show more
          </Button>
        </div>
      )}
      {people.isFetchNextPageError && (
        <InlineAlert variant="negative">
          <Content>{`More people couldn’t be loaded. ${errorMessage(people.error)}`}</Content>
        </InlineAlert>
      )}
    </div>
  );
}
