import type {GroupSummary} from '@beacon/core';
import {
  Badge,
  Button,
  ButtonGroup,
  Card,
  CardView,
  Collection,
  Content,
  Footer,
  Heading,
  IllustratedMessage,
  InlineAlert,
  ListView,
  ListViewItem,
  SearchField,
  SkeletonCollection,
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
import {WIDE_FRAME} from '../app/frame';
import {PageLayout} from '../app/PageLayout';
import {CreateGroupButton} from '../groups/GroupDialogs';
import {PRIVACY_LABELS, PrivacyIcon} from '../groups/privacy';
import {errorMessage} from '../lib/errors';
import {formatRelativeTime, plural} from '../lib/format';
import {discoverGroupsQuery, GROUP_ROLE_LABELS, myGroupsQuery} from '../lib/groups';
import {groupHref} from '../lib/links';
import {useShowMore} from '../lib/useShowMore';
import {metadata} from '../posts/RelativeTime';
import {measure} from '../ui/layout' with {type: 'macro'};
import {useMediaQuery} from '../ui/useMediaQuery';
import {useNow} from '../ui/useNow';

/** Typing pauses this long before Discover is searched. */
export const GROUP_SEARCH_DELAY_MS = 300;

export type GroupsTab = 'mine' | 'discover';

// The page is as tall as its lists and scrolls with the window, so the version stays at the
// bottom, after them. Discover shows more groups from a button under its list (see useShowMore).
const panel = style({display: 'flex', flexDirection: 'column', gap: 16, paddingTop: 16});

// A card's footer is at least as tall as S2's small badge (`Badge size="S"`, 24px on S2's scale),
// with or without one. A row's cards share its height, and S2 spreads each card's title and
// description down to its footer, so a card whose footer held the role badge had its description
// 8px above its neighbours', whose footers hold only the 16px "Last post" line. Merged with S2's
// own footer styles; its items stay aligned to the footer's end, so "Last post" lines up too.
const cardFooter = style({minHeight: 24});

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

/**
 * Your groups and the groups you could join, with search, and creating a group. The page takes
 * the whole width: from 1024px (the wide frame) the groups are a grid of S2 cards, as many across
 * as fit; below it, a list, as on phones.
 */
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
    <PageLayout title="Groups" actions={<CreateGroupButton />}>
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
    </PageLayout>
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
        // Its sentence keeps a readable length on a wide page.
        <div ref={controls} className={style({...measure()})}>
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

interface GroupListProps {
  label: string;
  items: GroupSummary[];
  loadingState: 'loading' | 'idle';
  emptyState: ReactNode;
}

/**
 * Groups, each a link to its page: from 1024px a grid of cards, below it a list. Either is as
 * tall as its items, with no `onLoadMore`: Discover shows more below it.
 */
function GroupList(props: GroupListProps) {
  const isWide = useMediaQuery(WIDE_FRAME, true);
  return isWide ? <GroupCards {...props} /> : <GroupRows {...props} />;
}

/** "Last post 3 hours ago", or "No posts yet". */
function lastPost(group: GroupSummary, now: number): ReactNode {
  if (!group.lastPostAt) return 'No posts yet';
  return (
    <>
      {'Last post '}
      <time dateTime={group.lastPostAt}>{formatRelativeTime(group.lastPostAt, now)}</time>
    </>
  );
}

/**
 * Groups as S2 cards (`CardView`, a React Aria grid: one tab stop, arrow keys across and down,
 * Enter opens a card), as many across as fit, no selection. Each card is a text tile, as groups
 * have no cover: the name, privacy and size, when it last had a post, and the reader's role where
 * it's more than a member's. While loading, S2's placeholder cards.
 */
function GroupCards({label, items, loadingState, emptyState}: GroupListProps) {
  const now = useNow();
  return (
    <CardView
      aria-label={label}
      layout="grid"
      size="L"
      loadingState={loadingState}
      renderEmptyState={() => emptyState}>
      {/* Rendered again as time passes, so "Last post" stays true. */}
      <Collection items={items} dependencies={[now]}>
        {group => (
          <Card id={group.id} textValue={group.name} href={groupHref(group.id)}>
            <Content>
              <Text slot="title">{group.name}</Text>
              <Text slot="description">{groupLine(group)}</Text>
            </Content>
            <Footer styles={cardFooter}>
              <span className={metadata}>{lastPost(group, now)}</span>
              {(group.viewerRole === 'admin' || group.viewerRole === 'moderator') && (
                <Badge variant="neutral" size="S">
                  {GROUP_ROLE_LABELS[group.viewerRole]}
                </Badge>
              )}
            </Footer>
          </Card>
        )}
      </Collection>
      {loadingState === 'loading' && (
        <SkeletonCollection>
          {() => (
            <Card>
              <Content>
                <Text slot="title">The group’s name</Text>
                <Text slot="description">Open · 24 members</Text>
              </Content>
              <Footer styles={cardFooter}>
                <Text>Last post 3 hours ago</Text>
              </Footer>
            </Card>
          )}
        </SkeletonCollection>
      )}
    </CardView>
  );
}

/** Groups as a list, as tall as its rows. */
function GroupRows({label, items, loadingState, emptyState}: GroupListProps) {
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
