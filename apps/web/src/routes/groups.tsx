import type {GroupSummary} from '@beacon/core';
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
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useInfiniteQuery, useQuery} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';
import {type ReactNode, useEffect, useRef, useState} from 'react';
import {DocumentTitle} from '../app/DocumentTitle';
import {PageHeading} from '../app/PageHeading';
import {CreateGroupButton} from '../groups/GroupDialogs';
import {PRIVACY_LABELS, PrivacyIcon} from '../groups/privacy';
import {errorMessage} from '../lib/errors';
import {plural} from '../lib/format';
import {discoverGroupsQuery, myGroupsQuery} from '../lib/groups';
import {groupHref} from '../lib/links';
import {useShowMore} from '../lib/useShowMore';

/** Typing pauses this long before Discover is searched. */
export const GROUP_SEARCH_DELAY_MS = 300;

export type GroupsTab = 'mine' | 'discover';

// The page is as tall as its lists and scrolls with the window, so the version stays at the
// bottom, after them. Discover shows more groups from a button under its list (see useShowMore).
const page = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 16,
  width: 'full',
  maxWidth: 960,
  padding: {default: 16, md: 32},
  boxSizing: 'border-box'
});

const header = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'end',
  justifyContent: 'space-between',
  gap: 16
});

const heading = style({font: 'heading-xl', color: 'heading', margin: 0});

const panel = style({display: 'flex', flexDirection: 'column', gap: 16, paddingTop: 16});

/** "Open · 12 members", or with "Archived" for an archived group. */
function groupLine(group: GroupSummary): string {
  return [
    PRIVACY_LABELS[group.privacy],
    plural(group.memberCount, 'member', 'members'),
    group.archivedAt ? 'Archived' : null
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Lower case and composed, so searching ignores case and how accents were typed. */
function searchable(text: string): string {
  return text.normalize('NFC').toLowerCase();
}

/** Your groups and the groups you could join, with search, and creating a group. */
export function GroupsPage() {
  const {tab = 'mine', q = ''} = useSearch({from: '/shell/groups'});
  const navigate = useNavigate({from: '/groups'});

  // What's typed shows at once; the address (and so the search) follows after a pause.
  const [text, setText] = useState(q);
  const [searched, setSearched] = useState(q);
  if (searched !== q) {
    setSearched(q);
    if (text.trim() !== q) setText(q);
  }
  function search(value: string) {
    const next = value.trim();
    if (next !== q) {
      void navigate({search: previous => ({...previous, q: next || undefined}), replace: true});
    }
  }
  useEffect(() => {
    if (text.trim() === q) return;
    const timer = setTimeout(() => search(text), GROUP_SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  });

  return (
    <div className={page}>
      <DocumentTitle page="Groups" />
      <div className={header}>
        <PageHeading styles={heading}>Groups</PageHeading>
        <CreateGroupButton />
      </div>
      <search aria-label="Groups">
        <SearchField
          label="Search groups"
          value={text}
          onChange={setText}
          onSubmit={search}
          onClear={() => search('')}
          styles={style({width: 'full', maxWidth: 480})}
        />
      </search>
      <Tabs
        aria-label="Groups"
        selectedKey={tab}
        onSelectionChange={key =>
          void navigate({
            search: previous => ({...previous, tab: key === 'discover' ? 'discover' : undefined})
          })
        }>
        <TabList>
          <Tab id="mine">Your groups</Tab>
          <Tab id="discover">Discover</Tab>
        </TabList>
        <TabPanel id="mine">
          <div className={panel}>
            <MyGroups q={q} />
          </div>
        </TabPanel>
        <TabPanel id="discover">
          <DiscoverGroups q={q} />
        </TabPanel>
      </Tabs>
    </div>
  );
}

function MyGroups({q}: {q: string}) {
  const groups = useQuery(myGroupsQuery);
  const navigate = useNavigate({from: '/groups'});
  if (groups.isError) {
    return (
      <LoadError
        heading="Your groups couldn’t be loaded"
        error={groups.error}
        retry={() => void groups.refetch()}
      />
    );
  }
  const query = searchable(q);
  const items = (groups.data?.items ?? []).filter(group =>
    searchable(group.name).includes(query)
  );
  return (
    <GroupList
      label={q ? `Your groups matching “${q}”` : 'Your groups'}
      items={items}
      loadingState={groups.isPending ? 'loading' : 'idle'}
      emptyState={
        q ? (
          <IllustratedMessage>
            <Heading>{`None of your groups match “${q}”`}</Heading>
            <Content>Check the spelling, or look for it in Discover.</Content>
          </IllustratedMessage>
        ) : (
          <IllustratedMessage>
            <Heading>You’re not in any groups yet</Heading>
            <Content>Find groups to join in Discover, or create one.</Content>
            <ButtonGroup>
              <Button
                variant="secondary"
                onPress={() =>
                  void navigate({search: previous => ({...previous, tab: 'discover'})})
                }>
                Discover groups
              </Button>
            </ButtonGroup>
          </IllustratedMessage>
        )
      }
    />
  );
}

function DiscoverGroups({q}: {q: string}) {
  const discover = useInfiniteQuery(discoverGroupsQuery(q));
  const items = discover.data?.pages.flatMap(page => page.items) ?? [];
  const area = useRef<HTMLDivElement>(null);
  const {showMore, controls} = useShowMore(discover, items, area);
  return (
    <div className={panel} ref={area}>
      {discover.isError && items.length === 0 ? (
        <LoadError
          heading="Groups couldn’t be loaded"
          error={discover.error}
          retry={() => void discover.refetch()}
        />
      ) : (
        <GroupList
          label={q ? `Groups to discover matching “${q}”` : 'Groups to discover'}
          items={items}
          loadingState={discover.isPending ? 'loading' : 'idle'}
          emptyState={
            q ? (
              <IllustratedMessage>
                <Heading>{`No groups match “${q}”`}</Heading>
                <Content>Check the spelling, or create the group yourself.</Content>
              </IllustratedMessage>
            ) : (
              <IllustratedMessage>
                <Heading>No more groups to discover</Heading>
                <Content>
                  You’re in every open and closed group. Create one for something new.
                </Content>
              </IllustratedMessage>
            )
          }
        />
      )}
      {discover.hasNextPage && (
        <div ref={controls}>
          {discover.isFetchNextPageError ? (
            <InlineAlert variant="negative">
              <Heading>More groups couldn’t be loaded</Heading>
              <Content>
                {errorMessage(discover.error)}{' '}
                <Button
                  variant="secondary"
                  isPending={discover.isFetchingNextPage}
                  onPress={showMore}>
                  Try again
                </Button>
              </Content>
            </InlineAlert>
          ) : (
            <Button variant="secondary" isPending={discover.isFetchingNextPage} onPress={showMore}>
              Show more groups
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** A list of groups, as tall as its rows. No `onLoadMore`: Discover shows more below it. */
function GroupList({
  label,
  items,
  loadingState,
  emptyState
}: {
  label: string;
  items: GroupSummary[];
  loadingState: 'loading' | 'idle';
  emptyState: ReactNode;
}) {
  return (
    <ListView
      aria-label={label}
      items={items}
      loadingState={loadingState}
      renderEmptyState={() => emptyState}>
      {group => (
        <ListViewItem id={group.id} textValue={group.name} href={groupHref(group.id)}>
          <PrivacyIcon privacy={group.privacy} />
          <Text>{group.name}</Text>
          <Text slot="description">{groupLine(group)}</Text>
        </ListViewItem>
      )}
    </ListView>
  );
}

function LoadError({heading, error, retry}: {heading: string; error: Error; retry: () => void}) {
  return (
    <IllustratedMessage styles={style({marginY: 32})}>
      <Heading>{heading}</Heading>
      <Content>{errorMessage(error)}</Content>
      <ButtonGroup>
        <Button variant="secondary" onPress={retry}>
          Try again
        </Button>
      </ButtonGroup>
    </IllustratedMessage>
  );
}
