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
import {useInfiniteQuery} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';
import {useEffect, useRef, useState} from 'react';
import {PageHeading} from '../app/PageHeading';
import {errorMessage} from '../lib/errors';
import {personHref} from '../lib/links';
import {directoryQuery, roleLine} from '../lib/people';
import {isAdminRole, useCurrentUser} from '../lib/session';
import {useShowMore} from '../lib/useShowMore';

/** Typing pauses this long before the directory is searched. */
export const SEARCH_DELAY_MS = 300;

// The page is as tall as the directory and scrolls with the window, so the version stays at the
// bottom, after it. More people load from a button under the list (see useShowMore).
const page = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 16,
  width: 'full',
  maxWidth: 960,
  padding: {default: 16, md: 32},
  boxSizing: 'border-box'
});

const heading = style({font: 'heading-xl', color: 'heading', margin: 0});

/** The people directory: everyone active in the organisation, searchable, a page at a time. */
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
  const area = useRef<HTMLDivElement>(null);
  const {showMore, controls} = useShowMore(directory, people, area);

  return (
    <div className={page} ref={area}>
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
        // No `onLoadMore`: see useShowMore.
        <ListView
          aria-label={q ? `People matching “${q}”` : 'People'}
          items={people}
          loadingState={directory.isPending ? 'loading' : 'idle'}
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
          }>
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
      {directory.hasNextPage && (
        <div ref={controls}>
          {directory.isFetchNextPageError ? (
            <InlineAlert variant="negative">
              <Heading>More people couldn’t be loaded</Heading>
              <Content>
                {errorMessage(directory.error)}{' '}
                <Button
                  variant="secondary"
                  isPending={directory.isFetchingNextPage}
                  onPress={showMore}>
                  Try again
                </Button>
              </Content>
            </InlineAlert>
          ) : (
            <Button variant="secondary" isPending={directory.isFetchingNextPage} onPress={showMore}>
              Show more people
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
