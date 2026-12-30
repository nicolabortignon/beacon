import type {UserSummary} from '@beacon/core';
import {
  Button,
  ButtonGroup,
  Content,
  Heading,
  IllustratedMessage,
  InlineAlert,
  ListView,
  ListViewItem,
  SearchField,
  Text
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {infiniteQueryOptions, useInfiniteQuery} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';
import {useEffect, useState} from 'react';
import {PageHeading} from '../app/PageHeading';
import {accountsApi} from '../lib/accounts';
import {errorMessage} from '../lib/errors';
import {personHref} from '../lib/links';
import {isAdminRole, useCurrentUser} from '../lib/session';

/** Typing pauses this long before the directory is searched. */
export const SEARCH_DELAY_MS = 300;

export function directoryQuery(q: string) {
  return infiniteQueryOptions({
    queryKey: ['users', 'directory', q],
    queryFn: ({pageParam, signal}) =>
      accountsApi.directory({q: q || undefined, cursor: pageParam}, signal),
    initialPageParam: null as string | null,
    getNextPageParam: page => page.nextCursor
  });
}

/** "Software Engineer · Engineering" */
export function roleLine({jobTitle, department}: Pick<UserSummary, 'jobTitle' | 'department'>) {
  return [jobTitle, department].filter(Boolean).join(' · ');
}

// The directory scrolls inside the page, which fills the window under the 56px header, so the
// list can load more people as it nears its end.
const page = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 16,
  width: 'full',
  maxWidth: 960,
  height: '[calc(100dvh - 56px)]',
  minHeight: 400,
  padding: {default: 16, md: 32},
  boxSizing: 'border-box'
});

const heading = style({font: 'heading-xl', color: 'heading', margin: 0});

/** The people directory: everyone active in the organisation, searchable, loaded as you scroll. */
export function PeoplePage() {
  const {q = ''} = useSearch({from: '/shell/people'});
  const navigate = useNavigate({from: '/people'});
  const isAdmin = isAdminRole(useCurrentUser()?.orgRole);

  // What's typed shows at once; the address (and so the search) follows after a pause.
  const [text, setText] = useState(q);
  const [searched, setSearched] = useState(q);
  if (searched !== q) {
    // The address changed (Back, Forward, a link): show its search, unless it's what's typed.
    setSearched(q);
    if (text.trim() !== q) setText(q);
  }
  function search(value: string) {
    const next = value.trim();
    if (next !== q) void navigate({search: next ? {q: next} : {}, replace: true});
  }
  useEffect(() => {
    if (text.trim() === q) return;
    const timer = setTimeout(() => search(text), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  });

  const directory = useInfiniteQuery(directoryQuery(q));
  const people = directory.data?.pages.flatMap(result => result.items) ?? [];
  const loadMore = () => {
    if (directory.hasNextPage && !directory.isFetchingNextPage) {
      void directory.fetchNextPage({cancelRefetch: false});
    }
  };

  return (
    <div className={page}>
      <title>People · Beacon</title>
      <PageHeading styles={heading}>People</PageHeading>
      {/* Labelled, since the header has a search landmark too. */}
      <search aria-label="People">
        <SearchField
          label="Search people"
          description="Search by name, email address, job title or department."
          value={text}
          onChange={setText}
          onSubmit={search}
          onClear={() => search('')}
          styles={style({width: 'full', maxWidth: 480})}
        />
      </search>
      {directory.isError && people.length === 0 ? (
        <IllustratedMessage styles={style({marginY: 32})}>
          <Heading>The directory couldn’t be loaded</Heading>
          <Content>{errorMessage(directory.error)}</Content>
          <ButtonGroup>
            <Button variant="secondary" onPress={() => void directory.refetch()}>
              Try again
            </Button>
          </ButtonGroup>
        </IllustratedMessage>
      ) : (
        <ListView
          aria-label={q ? `People matching “${q}”` : 'People'}
          items={people}
          loadingState={
            directory.isPending ? 'loading' : directory.isFetchingNextPage ? 'loadingMore' : 'idle'
          }
          onLoadMore={directory.hasNextPage ? loadMore : undefined}
          renderEmptyState={() =>
            q ? (
              <IllustratedMessage>
                <Heading>{`No one matches “${q}”`}</Heading>
                <Content>
                  Check the spelling, or search for a name, email address, job title or department.
                </Content>
              </IllustratedMessage>
            ) : (
              <IllustratedMessage>
                <Heading>No one’s here yet</Heading>
                <Content>
                  {isAdmin
                    ? 'Invite your colleagues from Admin, and they’ll appear here once they join.'
                    : 'Colleagues appear here once they join.'}
                </Content>
              </IllustratedMessage>
            )
          }
          styles={style({flexGrow: 1, minHeight: 0})}>
          {person => (
            <ListViewItem
              id={person.id}
              textValue={person.displayName}
              href={personHref(person.id)}>
              <Text>{person.displayName}</Text>
              {roleLine(person) && <Text slot="description">{roleLine(person)}</Text>}
            </ListViewItem>
          )}
        </ListView>
      )}
      {directory.isFetchNextPageError && (
        <InlineAlert variant="negative">
          <Heading>More people couldn’t be loaded</Heading>
          <Content>
            {errorMessage(directory.error)}{' '}
            <Button variant="secondary" size="S" onPress={loadMore}>
              Try again
            </Button>
          </Content>
        </InlineAlert>
      )}
    </div>
  );
}
