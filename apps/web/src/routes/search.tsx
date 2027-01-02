import {
  normaliseSearchQuery,
  SEARCH_QUERY_TOO_LONG,
  SEARCH_TYPES,
  searchQueryProblem,
  type SearchResult,
  searchResultKey,
  type SearchType
} from '@beacon/core';
import {
  Button,
  ButtonGroup,
  Content,
  Heading,
  IllustratedMessage,
  InlineAlert,
  Link,
  ProgressCircle,
  SearchField,
  Tab,
  TabList,
  TabPanel,
  Tabs
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useInfiniteQuery} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';
import {Fragment, type ReactNode, useEffect, useId, useRef, useState} from 'react';
import {PageLayout} from '../app/PageLayout';
import {errorMessage} from '../lib/errors';
import {plural} from '../lib/format';
import {problemOf} from '../lib/http';
import {hashtagHref} from '../lib/links';
import {resultList, SearchResultItem} from '../search/SearchResultItem';
import {searchQuery} from '../search/searchApi';
import {announce} from '../ui/announce';
import {measure} from '../ui/layout' with {type: 'macro'};

export const SEARCH_TYPE_LABELS: Record<SearchType, string> = {
  all: 'All',
  people: 'People',
  groups: 'Groups',
  posts: 'Posts',
  comments: 'Comments'
};

const panel = style({display: 'flex', flexDirection: 'column', gap: 24, paddingTop: 16});

// All's sections, in the order they're read at every width: one column, then from 1280px (S2's
// `xl`, where pages get a side column) people beside groups, and posts and comments across both.
// A plain grid rather than PageColumns: posts aren't a side column, and the narrow order stays.
const allSections = style({
  display: 'grid',
  gridTemplateColumns: {default: ['minmax(0, 1fr)'], xl: ['minmax(0, 1fr)', 'minmax(0, 1fr)']},
  columnGap: 32,
  rowGap: 24,
  alignItems: 'start'
});

// `isAcross`: the whole width of All's grid, for posts and comments, and for people or groups
// when they come alone.
const section = style<{isAcross: boolean}>({
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  minWidth: 0,
  gridColumnStart: {isAcross: 1},
  gridColumnEnd: {isAcross: -1}
});

const sectionHeading = style({font: 'title-lg', color: 'heading', margin: 0});

const note = style({font: 'body', color: 'body', margin: 0, ...measure()});

// An alert's sentences keep a readable length on the full-width page.
const readable = style({...measure()});

/**
 * Search: people, groups, posts and comments, finding only what the reader may see. The query
 * (`q`) and what to look through (`type`) live in the address, so results can be shared and Back
 * works. The page grows with its results and the window scrolls; "Show more" loads the next page.
 * It runs the page's whole width: All puts people beside groups from 1280px, and excerpts keep a
 * readable length.
 */
export function SearchPage() {
  const {q = '', type = 'all'} = useSearch({from: '/shell/search'});
  const navigate = useNavigate({from: '/search'});
  const tabs = useRef<HTMLDivElement>(null);

  // What's typed; the address follows when it's submitted.
  const [text, setText] = useState(q);
  const [searched, setSearched] = useState(q);
  const [tooLong, setTooLong] = useState(false);
  if (searched !== q) {
    // The address changed (Back, Forward, a link): show its search.
    setSearched(q);
    setText(q);
    setTooLong(false);
  }

  function submit(value: string) {
    const next = normaliseSearchQuery(value);
    if (searchQueryProblem(next) !== null) {
      setTooLong(true);
      return;
    }
    setTooLong(false);
    if (next !== q) void navigate({search: previous => ({...previous, q: next || undefined})});
  }

  function showType(next: SearchType) {
    void navigate({search: previous => ({...previous, type: next === 'all' ? undefined : next})});
  }

  /** From "See all people" and the like: the tab changes, and focus goes to it. */
  function seeAll(next: SearchType) {
    showType(next);
    requestAnimationFrame(() =>
      tabs.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus()
    );
  }

  return (
    <PageLayout
      title={q ? `Search: ${q}` : 'Search'}
      heading="Search"
      description="Find people, groups, posts and comments you can see.">
      {/* Labelled, since the header has a search landmark too. */}
      <search aria-label="Search page">
        <SearchField
          label="Search for"
          description="Put phrases in quotes, use #hashtags to find posts with them, and -word to leave a word out."
          value={text}
          onChange={value => {
            setText(value);
            if (tooLong) setTooLong(false);
          }}
          onSubmit={submit}
          onClear={() => submit('')}
          isInvalid={tooLong}
          errorMessage={SEARCH_QUERY_TOO_LONG}
          styles={style({width: 'full', maxWidth: 480})}
        />
      </search>
      {q === '' ? (
        <IllustratedMessage styles={style({marginY: 32})}>
          <Heading>Search Beacon</Heading>
          <Content>
            Type what you’re looking for and press Enter: a colleague’s name, a group, or words from
            a post or comment.
          </Content>
        </IllustratedMessage>
      ) : (
        <div ref={tabs}>
          <Tabs
            aria-label="What to search"
            selectedKey={type}
            onSelectionChange={key => showType(key as SearchType)}>
            <TabList>
              {SEARCH_TYPES.map(kind => (
                <Tab key={kind} id={kind}>
                  {SEARCH_TYPE_LABELS[kind]}
                </Tab>
              ))}
            </TabList>
            {SEARCH_TYPES.map(kind => (
              <TabPanel key={kind} id={kind}>
                <div className={panel}>
                  <Results q={q} type={kind} onSeeAll={seeAll} onShowAll={() => seeAll('all')} />
                </div>
              </TabPanel>
            ))}
          </Tabs>
        </div>
      )}
    </PageLayout>
  );
}

/** What went wrong with a search, for people: the server's words about the query, if any. */
function searchErrorMessage(error: unknown): string {
  const problem = problemOf(error);
  const field = problem?.fieldErrors.q ?? problem?.fieldErrors.cursor;
  return (
    field ??
    errorMessage(error, {busy: 'The search took too long. Try more specific words.'})
  );
}

/** The results of searching `type` for `q`, a page at a time. */
function Results({
  q,
  type,
  onSeeAll,
  onShowAll
}: {
  q: string;
  type: SearchType;
  onSeeAll: (type: SearchType) => void;
  onShowAll: () => void;
}) {
  const search = useInfiniteQuery(searchQuery(q, type));
  const pages = search.data?.pages ?? [];
  const first = pages[0];
  const items = pages.flatMap(page => page.items);
  const topPeople = first?.topPeople ?? [];
  const topGroups = first?.topGroups ?? [];
  const hashtags = first?.hashtags ?? [];
  const count = items.length + topPeople.length + topGroups.length;
  const quoted = `“${q}”`;

  const loadMore = () => {
    if (search.hasNextPage && !search.isFetchingNextPage) {
      void search.fetchNextPage({cancelRefetch: false});
    }
  };

  // What screen readers hear about the search: said through the page's one announcer when it
  // changes, and when a tab's panel opens. A live region in each panel would be new to the page
  // each time, and Safari misses what a new region says first.
  let status = '';
  let body: ReactNode;
  if (search.isPending) {
    status = `Searching for ${quoted}…`;
    body = (
      <div className={style({display: 'flex', justifyContent: 'center', paddingY: 32})}>
        <ProgressCircle isIndeterminate aria-label="Searching" />
      </div>
    );
  } else if (search.isError && pages.length === 0) {
    const isQueryProblem = problemOf(search.error)?.status === 422;
    status = 'The search couldn’t be done.';
    body = (
      <IllustratedMessage styles={style({marginY: 32})}>
        <Heading>The search couldn’t be done</Heading>
        <Content>{searchErrorMessage(search.error)}</Content>
        {!isQueryProblem && (
          <ButtonGroup>
            <Button variant="secondary" onPress={() => void search.refetch()}>
              Try again
            </Button>
          </ButtonGroup>
        )}
      </IllustratedMessage>
    );
  } else if (count === 0) {
    status = `No results for ${quoted}.`;
    body = (
      <IllustratedMessage styles={style({marginY: 32})}>
        <Heading>{`No results for ${quoted}`}</Heading>
        <Content>
          {hashtags.length > 0
            ? 'No posts you can see carry these hashtags with these words.'
            : 'Check the spelling, or try other or fewer words.'}
        </Content>
        {type !== 'all' && (
          <ButtonGroup>
            <Button variant="secondary" onPress={onShowAll}>
              Search everything
            </Button>
          </ButtonGroup>
        )}
      </IllustratedMessage>
    );
  } else {
    status = `${plural(count, 'result', 'results')} for ${quoted}${
      search.hasNextPage ? '. Show more for more results.' : '.'
    }`;
    const sections = (
      <>
        {topPeople.length > 0 && (
          <ResultSection heading="People" items={topPeople} isAcross={topGroups.length === 0}>
            {first?.morePeople && (
              <div>
                <Button variant="secondary" onPress={() => onSeeAll('people')}>
                  See all people
                </Button>
              </div>
            )}
          </ResultSection>
        )}
        {topGroups.length > 0 && (
          <ResultSection heading="Groups" items={topGroups} isAcross={topPeople.length === 0}>
            {first?.moreGroups && (
              <div>
                <Button variant="secondary" onPress={() => onSeeAll('groups')}>
                  See all groups
                </Button>
              </div>
            )}
          </ResultSection>
        )}
        {items.length > 0 &&
          (type === 'all' ? (
            <ResultSection heading="Posts and comments" items={items} isAcross />
          ) : (
            <ul aria-label={`${SEARCH_TYPE_LABELS[type]} matching ${quoted}`} className={resultList}>
              {items.map(result => (
                <SearchResultItem key={searchResultKey(result)} result={result} />
              ))}
            </ul>
          ))}
      </>
    );
    body = (
      <>
        {type === 'all' ? <div className={allSections}>{sections}</div> : sections}
        {search.isFetchNextPageError && (
          <div className={readable}>
            <InlineAlert variant="negative">
              <Heading>More results couldn’t be loaded</Heading>
              <Content>{searchErrorMessage(search.error)}</Content>
            </InlineAlert>
          </div>
        )}
        {search.hasNextPage && (
          <div>
            <Button variant="secondary" isPending={search.isFetchingNextPage} onPress={loadMore}>
              {search.isFetchNextPageError ? 'Try again' : 'Show more'}
            </Button>
          </div>
        )}
      </>
    );
  }

  useEffect(() => {
    if (status) announce(status);
  }, [status]);

  return (
    <>
      {hashtags.length > 0 && <HashtagNote hashtags={hashtags} />}
      {body}
    </>
  );
}

/**
 * A titled list of results, such as the best people for `all`. `isAcross` spans All's grid, which
 * otherwise puts people beside groups from 1280px.
 */
function ResultSection({
  heading,
  items,
  isAcross = false,
  children
}: {
  heading: string;
  items: SearchResult[];
  isAcross?: boolean;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={section({isAcross})}>
      <h2 id={id} className={sectionHeading}>
        {heading}
      </h2>
      <ul aria-labelledby={id} className={resultList}>
        {items.map(result => (
          <SearchResultItem key={searchResultKey(result)} result={result} />
        ))}
      </ul>
      {children}
    </section>
  );
}

/** Which hashtags the search looked for, each linking to its feed. */
function HashtagNote({hashtags}: {hashtags: string[]}) {
  return (
    <p className={note}>
      {'Posts with '}
      {hashtags.map((tag, index) => (
        <Fragment key={tag}>
          {index > 0 && (index === hashtags.length - 1 ? ' and ' : ', ')}
          <Link href={hashtagHref(tag)}>{`#${tag}`}</Link>
        </Fragment>
      ))}
      {' that you can see, newest first.'}
    </p>
  );
}
