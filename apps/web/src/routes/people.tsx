import {
  type DirectoryFacet,
  type DirectoryFilters,
  hasDirectoryFilters,
  type UserSummary
} from '@beacon/core';
import {
  Button,
  ButtonGroup,
  Content,
  Heading,
  IllustratedMessage,
  InlineAlert,
  ListView,
  ListViewItem,
  Picker,
  PickerItem,
  SearchField,
  Tab,
  Tag,
  TagGroup,
  TabList,
  TabPanel,
  Tabs,
  Text,
  UserCard
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useInfiniteQuery, useQuery} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';
import {type ReactNode, useEffect, useRef, useState} from 'react';
import {WIDE_FRAME} from '../app/frame';
import {PageLayout} from '../app/PageLayout';
import {errorMessage} from '../lib/errors';
import {personHref} from '../lib/links';
import {
  ALL_CHOICE,
  directoryAnnouncement,
  directoryLabel,
  directoryNobody,
  directoryQuery,
  facetsQuery,
  filterChoices,
  roleLine,
  spelledFilters
} from '../lib/people';
import {isAdminRole, useCurrentUser} from '../lib/session';
import {useAnnounceResults} from '../lib/useAnnounceResults';
import {useShowMore} from '../lib/useShowMore';
import {OrgChart} from '../people/OrgChart';
import {announce} from '../ui/announce';
import {CardGrid, cardByKey} from '../ui/CardGrid';
import {measure} from '../ui/layout' with {type: 'macro'};
import {PersonAvatar} from '../ui/PersonAvatar';
import {useMediaQuery} from '../ui/useMediaQuery';

/** Typing pauses this long before the directory is searched. */
export const SEARCH_DELAY_MS = 300;

// The page is as tall as the directory or the chart and scrolls with the window, so the version
// stays at the bottom, after them. More people load from a button under the directory (see
// useShowMore); the chart scrolls sideways by itself when it's wider than the page.
const panel = style({display: 'flex', flexDirection: 'column', gap: 16, paddingTop: 16});

// The search, then the filters under it (Canopus): the two pickers side by side, wrapping on a
// narrow screen, and the filters in use under them.
const searchArea = style({display: 'flex', flexDirection: 'column', gap: 16});
const pickers = style({display: 'flex', flexWrap: 'wrap', alignItems: 'end', gap: 16});

// Alerts and the "Show more" controls hold sentences: they keep a readable length on a wide page.
const readable = style({...measure()});

/**
 * People: the directory, and the org chart. Each tab has its own address (`?tab=org-chart`). The
 * page takes the whole width: from 1024px (the wide frame) the directory is a grid of S2 user
 * cards, as many across as fit; below it, a list, as on phones. The chart is as wide as the page.
 */
export function PeoplePage() {
  const {q = '', tab = 'directory', focus, department, location} = useSearch({
    from: '/shell/people'
  });
  const navigate = useNavigate({from: '/people'});
  const isChart = tab === 'org-chart';
  return (
    <PageLayout title={isChart ? 'Org chart · People' : 'People'} heading="People">
      <Tabs
        aria-label="People"
        // The chart scrolls sideways inside its own area; nothing here may grow to fit it.
        styles={style({minWidth: 0})}
        selectedKey={tab}
        onSelectionChange={key =>
          void navigate({
            search: previous => ({
              ...previous,
              tab: key === 'org-chart' ? 'org-chart' : undefined,
              focus: undefined
            })
          })
        }>
        <TabList>
          <Tab id="directory">Directory</Tab>
          <Tab id="org-chart">Org chart</Tab>
        </TabList>
        <TabPanel id="directory">
          <Directory q={q} filters={{department, location}} />
        </TabPanel>
        <TabPanel id="org-chart" styles={style({minWidth: 0})}>
          <OrgChart focus={focus} />
        </TabPanel>
      </Tabs>
    </PageLayout>
  );
}

/**
 * Everyone active in the organisation, a page at a time: searchable, and filtered by department
 * and location (Canopus), both kept in the address so a filtered list can be shared.
 */
function Directory({q, filters}: {q: string; filters: DirectoryFilters}) {
  const navigate = useNavigate({from: '/people'});
  const isAdmin = isAdminRole(useCurrentUser()?.orgRole);
  const searchRef = useRef<HTMLElement>(null);
  const isFiltered = hasDirectoryFilters(filters);

  // What's typed shows at once; the address (and so the search) follows after a pause.
  const [text, setText] = useState(q);
  const [searched, setSearched] = useState(q);
  if (searched !== q) {
    // The address changed (Back, Forward, a link): show its search, unless it's what's typed.
    setSearched(q);
    if (text.trim() !== q) setText(q);
  }
  // A new search or filter replaces the address rather than adding to the history, and keeps the
  // rest of it: searching keeps the filters, and filtering the search.
  function search(value: string) {
    const next = value.trim();
    if (next !== q) {
      void navigate({search: previous => ({...previous, q: next || undefined}), replace: true});
    }
  }
  function filter(changes: DirectoryFilters) {
    void navigate({search: previous => ({...previous, ...changes}), replace: true});
  }
  function focusSearch() {
    searchRef.current?.querySelector<HTMLElement>('input')?.focus();
  }
  /** Clears both filters. Their tags and the empty state go, so focus moves to the search. */
  function clearFilters() {
    filter({department: undefined, location: undefined});
    focusSearch();
  }
  /** Removes the filters of the tags removed; with the last, focus moves to the search. */
  function removeFilters(keys: Iterable<unknown>) {
    const changes: DirectoryFilters = {};
    for (const key of keys) {
      if (key === 'department' || key === 'location') changes[key] = undefined;
    }
    filter(changes);
    if (!hasDirectoryFilters({...filters, ...changes})) focusSearch();
  }
  useEffect(() => {
    if (text.trim() === q) return;
    const timer = setTimeout(() => search(text), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  });

  const directory = useInfiniteQuery(directoryQuery(q, filters));
  const people = directory.data?.pages.flatMap(result => result.items) ?? [];
  const area = useRef<HTMLDivElement>(null);
  // From 1024px the directory is cards, below it a list (PeopleList).
  const isWide = useMediaQuery(WIDE_FRAME, true);
  const {showMore, controls} = useShowMore(
    directory,
    people,
    area,
    isWide ? cardByKey : undefined
  );
  // The choices load beside the people, never before them: while they load, or if they fail, the
  // pickers say so and the list stays as it is. A failure never disables the pickers, whose trigger
  // may have focus: they still offer everyone and the value in use.
  const choices = facetsQuery(filters);
  const choicesKey = JSON.stringify(choices.queryKey);
  const facets = useQuery(choices);
  // Loading the first time, or with one list kept from the last answer (see facetsQuery).
  const choicesLoading = facets.isPending || facets.isPlaceholderData;
  // The filters in use as the pickers spell them, for the tags, the list's name and what's said.
  const shown = spelledFilters(filters, facets.data);
  const pickersRef = useRef<HTMLDivElement>(null);
  // "Try again": the filters whose choices it asks for again, and why they failed. Asking again
  // forgets the error (the query is pending once more), so the alert keeps it, its button pending
  // and focused, until the answer. Other filters forget the retry.
  const [retry, setRetry] = useState<{key: string; error: Error} | null>(null);
  const retrying = retry?.key === choicesKey ? retry : null;
  if (retry !== null && retrying === null) setRetry(null);
  const facetsError =
    facets.isError && facets.data === undefined
      ? facets.error
      : retrying !== null && facets.isFetching
        ? retrying.error
        : null;
  const facetsFailed = facetsError !== null;
  // Once it's answered: with the choices, the alert goes with the button that had focus, so focus
  // moves to the first picker; with another failure, focus stays on the button and screen readers
  // hear it again. Nothing else moves focus here.
  useEffect(() => {
    if (retrying === null || facets.isFetching) return;
    setRetry(null);
    if (facets.isSuccess) pickersRef.current?.querySelector<HTMLElement>('button')?.focus();
    else if (facets.isError) announce(`Filters couldn’t be loaded. ${errorMessage(facets.error)}`);
  }, [retrying, facets.isFetching, facets.isSuccess, facets.isError, facets.error]);
  function retryFacets() {
    if (facetsError === null) return;
    setRetry({key: choicesKey, error: facetsError});
    void facets.refetch();
  }

  // Screen readers hear how many people a new search or filter found, once they arrive.
  useAnnounceResults(
    {q, department: filters.department, location: filters.location},
    directory.isSuccess ? people.length : undefined,
    directory.hasNextPage,
    directoryAnnouncement(q, shown)
  );

  return (
    <div className={panel} ref={area}>
      {/* Labelled, since the header has a search landmark too. */}
      <search aria-label="People" ref={searchRef} className={searchArea}>
        <SearchField
          label="Search people"
          description="Search by name, email address, job title or department."
          value={text}
          onChange={setText}
          onSubmit={search}
          onClear={() => search('')}
          styles={style({width: 'full', maxWidth: 480})}
        />
        <div className={pickers} ref={pickersRef}>
          <FilterPicker
            label="Department"
            allLabel="All departments"
            facets={facets.data?.departments}
            value={filters.department}
            isLoading={choicesLoading && facets.data?.departments === undefined}
            onChange={department => filter({department})}
          />
          <FilterPicker
            label="Location"
            allLabel="All locations"
            facets={facets.data?.locations}
            value={filters.location}
            isLoading={choicesLoading && facets.data?.locations === undefined}
            onChange={location => filter({location})}
          />
        </div>
        {facetsFailed && (
          <div className={readable}>
            <InlineAlert variant="negative">
              <Heading>Filters couldn’t be loaded</Heading>
              <Content>
                {errorMessage(facetsError)}{' '}
                <Button
                  variant="secondary"
                  isPending={facets.isFetching}
                  onPress={retryFacets}>
                  Try again
                </Button>
              </Content>
            </InlineAlert>
          </div>
        )}
        {isFiltered && (
          <FiltersInUse filters={shown} onRemove={removeFilters} onClear={clearFilters} />
        )}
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
        <PeopleList
          isWide={isWide}
          label={directoryLabel(q, shown)}
          items={people}
          loadingState={directory.isPending ? 'loading' : 'idle'}
          emptyState={
            isFiltered ? (
              <IllustratedMessage>
                <Heading>{directoryNobody(q, shown)}</Heading>
                <Content>
                  {q
                    ? 'Try other filters or another search, or clear the filters.'
                    : 'Try another department or location, or clear the filters.'}
                </Content>
                <ButtonGroup>
                  <Button variant="secondary" onPress={clearFilters}>
                    Clear filters
                  </Button>
                </ButtonGroup>
              </IllustratedMessage>
            ) : q ? (
              <IllustratedMessage>
                <Heading>{directoryNobody(q, shown)}</Heading>
                <Content>
                  Check the spelling, or search for a name, email address, job title or department.
                </Content>
              </IllustratedMessage>
            ) : (
              <IllustratedMessage>
                <Heading>{directoryNobody(q, shown)}</Heading>
                <Content>
                  {isAdmin
                    ? 'Invite your colleagues from Admin, and they’ll appear here once they join.'
                    : 'Colleagues appear here once they join.'}
                </Content>
              </IllustratedMessage>
            )
          }
        />
      )}
      {directory.hasNextPage && (
        <div ref={controls} className={readable}>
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

interface FilterPickerProps {
  label: string;
  /** The first choice, everyone: "All departments". */
  allLabel: string;
  /** The values to offer, with how many people have each; undefined until they've loaded. */
  facets: DirectoryFacet[] | undefined;
  /** The value in use, if any. */
  value: string | undefined;
  isLoading: boolean;
  /** Called with the value chosen, or undefined for everyone. */
  onChange: (value: string | undefined) => void;
}

/**
 * A directory filter: an S2 `Picker` labelled with what it filters, offering everyone first and
 * then each value, with how many people have it as its description ("42 people"). Screen readers
 * hear the value chosen with the label. S2 shows its own spinner while the values load.
 */
function FilterPicker({
  label,
  allLabel,
  facets,
  value,
  isLoading,
  onChange
}: FilterPickerProps) {
  const {choices, selectedKey} = filterChoices(facets, value);
  const items = [{key: ALL_CHOICE, value: allLabel, description: null}, ...choices];
  return (
    <Picker
      label={label}
      items={items}
      selectedKey={selectedKey}
      loadingState={isLoading ? 'loading' : 'idle'}
      onSelectionChange={key => {
        if (key === null || key === selectedKey) return;
        onChange(choices.find(choice => choice.key === key)?.value);
      }}>
      {item => (
        <PickerItem id={item.key} textValue={item.value}>
          <Text slot="label">{item.value}</Text>
          {item.description && <Text slot="description">{item.description}</Text>}
        </PickerItem>
      )}
    </Picker>
  );
}

/**
 * The filters in use, as an S2 `TagGroup`: each a removable tag ("Department: Engines", Delete or
 * Backspace removes it), and the group's "Clear filters" action.
 */
function FiltersInUse({
  filters,
  onRemove,
  onClear
}: {
  filters: DirectoryFilters;
  onRemove: (keys: Iterable<unknown>) => void;
  onClear: () => void;
}) {
  const tags = [
    filters.department !== undefined && {
      id: 'department',
      label: `Department: ${filters.department}`
    },
    filters.location !== undefined && {id: 'location', label: `Location: ${filters.location}`}
  ].filter(tag => tag !== false);
  return (
    <TagGroup
      aria-label="Filters in use"
      items={tags}
      onRemove={onRemove}
      groupActionLabel="Clear filters"
      onGroupAction={onClear}>
      {tag => (
        <Tag id={tag.id} textValue={tag.label}>
          {tag.label}
        </Tag>
      )}
    </TagGroup>
  );
}

interface PeopleListProps {
  label: string;
  items: UserSummary[];
  loadingState: 'loading' | 'idle';
  emptyState: ReactNode;
}

/**
 * People, each a link to their profile: from 1024px a grid of cards, below it a list. Either is as
 * tall as its items, with no `onLoadMore`: more people come from "Show more people" under it.
 */
function PeopleList({isWide, ...props}: PeopleListProps & {isWide: boolean}) {
  return isWide ? <PeopleCards {...props} /> : <PeopleRows {...props} />;
}

/**
 * People as S2 user cards in a `CardGrid`, as many across as fit: each person's face (their photo
 * or initials, at the card's avatar size), name and role, the whole card a link to their profile.
 * Not S2's `CardView`, which guessed the height of the cards out of the window's reach, so the page
 * changed height as it scrolled (see `ui/CardGrid.tsx`). While loading, S2's placeholder cards, so
 * the empty state doesn't flash before the first page.
 */
function PeopleCards({label, items, loadingState, emptyState}: PeopleListProps) {
  return (
    <CardGrid
      aria-label={label}
      items={items}
      isLoading={loadingState === 'loading'}
      emptyState={emptyState}
      placeholder={
        <UserCard>
          {/* A grey circle where the person's face will be. */}
          <PersonAvatar name="" photo={null} />
          <Content>
            <Text slot="title">Their full name</Text>
            <Text slot="description">Job title · Department</Text>
          </Content>
        </UserCard>
      }>
      {person => (
        <UserCard href={personHref(person.id)}>
          <PersonAvatar name={person.displayName} id={person.id} photo={person.photo} />
          <Content>
            <Text slot="title">{person.displayName}</Text>
            {roleLine(person) && <Text slot="description">{roleLine(person)}</Text>}
          </Content>
        </UserCard>
      )}
    </CardGrid>
  );
}

// Inside a ListView row, children sit on the row's grid: the face goes in S2's "icon" area, beside
// both the name and the role. S2's own image slot there is a 32px rounded square; people are
// circles, so it's PersonAvatar (the 32px photo or initials, as in Notifications and Chat).
const rowAvatar = style({
  gridArea: 'icon',
  gridRowEnd: 'span 2',
  alignSelf: 'center',
  display: 'flex',
  marginEnd: 12
});

/**
 * People as a list, as tall as its rows: each person's face (their photo or initials, as on the
 * cards), name and role. The face is decorative; the row is named by the person's name.
 */
function PeopleRows({label, items, loadingState, emptyState}: PeopleListProps) {
  return (
    <ListView
      aria-label={label}
      items={items}
      loadingState={loadingState}
      renderEmptyState={() => emptyState}>
      {person => (
        <ListViewItem id={person.id} textValue={person.displayName} href={personHref(person.id)}>
          <span className={rowAvatar}>
            <PersonAvatar name={person.displayName} id={person.id} photo={person.photo} />
          </span>
          <Text>{person.displayName}</Text>
          {roleLine(person) && <Text slot="description">{roleLine(person)}</Text>}
        </ListViewItem>
      )}
    </ListView>
  );
}
