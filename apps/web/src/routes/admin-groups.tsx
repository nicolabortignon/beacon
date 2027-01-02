import type {AdminGroup, AdminGroupsFilters, GroupPrivacy, GroupState} from '@beacon/core';
import {
  Badge,
  Button,
  ButtonGroup,
  Cell,
  Checkbox,
  Column,
  Content,
  Heading,
  IllustratedMessage,
  InlineAlert,
  Link,
  Picker,
  PickerItem,
  Row,
  StatusLight,
  TableBody,
  TableHeader,
  TableView
} from '@react-spectrum/s2';
import {iconStyle, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useInfiniteQuery} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';
import {useRef} from 'react';
import {VisuallyHidden} from 'react-aria-components';
import {PageLayout} from '../app/PageLayout';
import {PRIVACY_LABELS, PrivacyIcon} from '../groups/privacy';
import {GroupActions} from '../groups-admin/GroupActions';
import {errorMessage} from '../lib/errors';
import {formatDate, formatDateTime, formatRelativeTime, plural} from '../lib/format';
import {
  adminGroupsQuery,
  groupLabel,
  hiddenCreated,
  requirementLabel,
  STATE_LABELS
} from '../lib/groupsAdmin';
import {groupHref} from '../lib/links';
import {useCurrentUser} from '../lib/session';
import {useAnnounceResults} from '../lib/useAnnounceResults';
import {useShowMore} from '../lib/useShowMore';
import {besideFields, filterBar} from '../ui/filterBar';
import {measure} from '../ui/layout' with {type: 'macro'};
import {metaFont} from '../ui/meta' with {type: 'macro'};
import {tableHeight} from '../ui/table';
import {SearchFilter} from './admin-people';

// Metadata: Geist Mono at a fixed 12px. `color` comes after `font` wherever both are set, since
// `font` sets a colour too.
const mono = style({
  ...metaFont(),
  color: 'gray-700'
});

// The table's own text size, quieter: a hidden group's stand-in for the name it can't show.
const quiet = style({color: 'gray-700'});

const nameCell = style({display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8});
// A deleted group's state, with when and by whom under it.
const stateCell = style({display: 'flex', flexDirection: 'column', alignItems: 'start', gap: 2});
const privacyCell = style({display: 'inline-flex', alignItems: 'center', gap: 4});

// The table scrolls sideways inside its own region on narrow screens, never the page. Its columns'
// least widths fit their headers and longest values ("Members", "No admin", "12 minutes ago",
// "23 Nov 2026") on one line, and add up to 940px: every column shows from 1280px (960px of page,
// 945 beside a classic scrollbar); at 1024px (704px) the table scrolls.
// Inline-size containment keeps the region's width from depending on the table's, whatever sizes
// the boxes around it.
const tableRegion = style({minWidth: 0, width: 'full', contain: 'inline-size'});

// Alerts and the "Show more" controls hold sentences: they keep a readable length on the page's
// whole width (S2's InlineAlert has no width of its own).
const readable = style({...measure()});

/** How many groups the filters found, for the shared announcer. */
function announcedGroups(count: number): string {
  return plural(count, 'group', 'groups');
}

/**
 * Admin › Groups (Fomalhaut): every group in the organisation, filtered by what the address says
 * (see groupsFiltersFrom), with the groups nobody runs flagged, and each group's actions. Secret
 * groups the reader isn't in are listed without their name. Deleted groups are listed only under
 * the Deleted state, to be restored.
 */
export function AdminGroupsPage() {
  const user = useCurrentUser();
  const filters = useSearch({from: '/shell/admin/groups'});
  const navigate = useNavigate({from: '/admin/groups'});
  const groups = useInfiniteQuery(adminGroupsQuery(filters));
  const items = groups.data?.pages.flatMap(page => page.items) ?? [];
  const withoutAdmin = groups.data?.pages[0]?.withoutAdmin ?? 0;
  const area = useRef<HTMLDivElement>(null);
  const searchArea = useRef<HTMLElement>(null);
  const {showMore, controls} = useShowMore(groups, items, area);
  const isFiltered = Object.values(filters).some(value => value !== undefined);
  // The Deleted state, and no other filter: the empty list says what it's for.
  const onlyDeleted =
    filters.state === 'deleted' && !filters.q && !filters.privacy && !filters.needsAdmin;

  function filter(changes: Partial<AdminGroupsFilters>) {
    void navigate({
      search: current => ({...current, ...changes}),
      replace: true
    });
  }
  /** Clears every filter. The button goes with them, so focus moves to the search field. */
  function clearFilters() {
    void navigate({search: {}, replace: true});
    searchArea.current?.querySelector<HTMLElement>('input')?.focus();
  }
  /** After a change, if the row that had focus went away, focus moves to the table. */
  function keepFocus() {
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) {
      area.current?.querySelector<HTMLElement>('[role="grid"]')?.focus();
    }
  }

  useAnnounceResults(filters, groups.isSuccess ? items.length : undefined, groups.hasNextPage, {
    none: 'No groups match these filters.',
    some: announcedGroups
  });

  if (!user) return null;
  return (
    <PageLayout
      title="Groups"
      description={
        'Every group in your organisation: find groups nobody runs, appoint admins, archive ' +
        'groups that are done, and delete or restore groups.'
      }>
      {withoutAdmin > 0 && !filters.needsAdmin && (
        <InlineAlert variant="notice" styles={readable}>
          <Heading>{`${plural(withoutAdmin, 'group has', 'groups have')} no admin`}</Heading>
          <Content>
            Nobody can change their settings, manage their members or answer requests to join
            until someone is appointed.{' '}
            <Button variant="secondary" onPress={() => filter({needsAdmin: true})}>
              Show them
            </Button>
          </Content>
        </InlineAlert>
      )}
      <search ref={searchArea} aria-label="Groups" className={filterBar}>
        <SearchFilter
          label="Search groups"
          description="Group names."
          value={filters.q}
          onChange={q => filter({q})}
        />
        <Picker
          label="Privacy"
          selectedKey={filters.privacy ?? 'any'}
          onSelectionChange={key =>
            filter({
              privacy: key === 'any' || key === null ? undefined : (key as GroupPrivacy)
            })
          }>
          <PickerItem id="any">Any privacy</PickerItem>
          <PickerItem id="open">{PRIVACY_LABELS.open}</PickerItem>
          <PickerItem id="closed">{PRIVACY_LABELS.closed}</PickerItem>
          <PickerItem id="secret">{PRIVACY_LABELS.secret}</PickerItem>
        </Picker>
        <Picker
          label="State"
          selectedKey={filters.state ?? 'any'}
          onSelectionChange={key =>
            filter({
              state: key === 'any' || key === null ? undefined : (key as GroupState)
            })
          }>
          <PickerItem id="any">Any state</PickerItem>
          <PickerItem id="active">{STATE_LABELS.active}</PickerItem>
          <PickerItem id="archived">{STATE_LABELS.archived}</PickerItem>
          <PickerItem id="deleted">{STATE_LABELS.deleted}</PickerItem>
        </Picker>
        <div className={besideFields}>
          <Checkbox
            isSelected={filters.needsAdmin === true}
            onChange={selected => filter({needsAdmin: selected ? true : undefined})}>
            Without an admin
          </Checkbox>
          <Checkbox
            isSelected={filters.required === true}
            onChange={selected => filter({required: selected ? true : undefined})}>
            Required
          </Checkbox>
          {isFiltered && (
            <Button variant="secondary" onPress={clearFilters}>
              Clear filters
            </Button>
          )}
        </div>
      </search>
      {groups.isError && items.length === 0 ? (
        <IllustratedMessage styles={style({marginY: 32})}>
          <Heading>Groups couldn’t be loaded</Heading>
          <Content>{errorMessage(groups.error)}</Content>
          <ButtonGroup>
            <Button variant="secondary" onPress={() => void groups.refetch()}>
              Try again
            </Button>
          </ButtonGroup>
        </IllustratedMessage>
      ) : (
        <div ref={area} className={tableRegion}>
          {/* No `onLoadMore` and no height: the table grows, and "Show more" loads (useShowMore).
              Without rows it has one, for its empty state (ui/table.ts). */}
          <TableView
            aria-label="Groups"
            styles={tableHeight(items.length)}
            overflowMode="wrap"
            loadingState={groups.isPending ? 'loading' : 'idle'}>
            {/* Weighted, so the page's extra width goes to the names, with their badges: three
                shares to each short column's one. Privacy, counts and dates stop at a width that
                holds their values ("Closed", "No admin", "12 minutes ago", "23 Nov 2026"), and
                State at one that holds a deleted group's time and who deleted it. At their least
                (1280px), the short columns hold their headers and values whole (Switzer; 32px of
                padding each) and no more, so a name keeps 193px: a Sample badge stays beside a
                name of up to 13 or so letters ("Board games") rather than dropping below it. */}
            <TableHeader>
              <Column isRowHeader minWidth={193} defaultWidth="3fr">
                Name
              </Column>
              <Column minWidth={96} maxWidth={128}>
                Privacy
              </Column>
              <Column minWidth={112} maxWidth={200}>
                State
              </Column>
              <Column minWidth={102} maxWidth={112}>
                Members
              </Column>
              <Column minWidth={110} maxWidth={128}>
                Admins
              </Column>
              <Column minWidth={130} maxWidth={144}>
                Last post
              </Column>
              <Column minWidth={110} maxWidth={132}>
                Created
              </Column>
              <Column width={87} align="end">
                Actions
              </Column>
            </TableHeader>
            <TableBody
              items={items}
              renderEmptyState={() =>
                onlyDeleted ? (
                  <IllustratedMessage>
                    <Heading>No deleted groups</Heading>
                    <Content>Groups you delete appear here, and can be restored.</Content>
                  </IllustratedMessage>
                ) : isFiltered ? (
                  <IllustratedMessage>
                    <Heading>No groups match these filters</Heading>
                    <Content>Try other filters, or clear them to see every group.</Content>
                  </IllustratedMessage>
                ) : (
                  <IllustratedMessage>
                    <Heading>No groups yet</Heading>
                    <Content>Groups people create appear here.</Content>
                  </IllustratedMessage>
                )
              }>
              {group => (
                <Row id={group.id}>
                  <Cell>
                    <Name group={group} />
                  </Cell>
                  <Cell>
                    <span className={privacyCell}>
                      <PrivacyIcon
                        privacy={group.privacy}
                        styles={iconStyle({size: 'XS', color: 'neutral'})}
                      />
                      {PRIVACY_LABELS[group.privacy]}
                    </span>
                  </Cell>
                  <Cell>
                    <State group={group} />
                  </Cell>
                  <Cell>
                    {group.memberCount === null ? (
                      <span className={mono}>Hidden</span>
                    ) : (
                      group.memberCount.toLocaleString('en-GB')
                    )}
                  </Cell>
                  <Cell>
                    {group.adminCount === 0 ? (
                      <StatusLight variant="notice">No admin</StatusLight>
                    ) : (
                      group.adminCount.toLocaleString('en-GB')
                    )}
                  </Cell>
                  <Cell>
                    <LastPost group={group} />
                  </Cell>
                  <Cell>
                    <time dateTime={group.createdAt} className={mono}>
                      {formatDate(group.createdAt)}
                    </time>
                  </Cell>
                  <Cell align="end">
                    <GroupActions group={group} onSettled={keepFocus} />
                  </Cell>
                </Row>
              )}
            </TableBody>
          </TableView>
        </div>
      )}
      {groups.hasNextPage && (
        <div ref={controls} className={readable}>
          {groups.isFetchNextPageError ? (
            <InlineAlert variant="negative">
              <Heading>More groups couldn’t be loaded</Heading>
              <Content>
                {errorMessage(groups.error)}{' '}
                <Button
                  variant="secondary"
                  isPending={groups.isFetchingNextPage}
                  onPress={showMore}>
                  Try again
                </Button>
              </Content>
            </InlineAlert>
          ) : (
            <Button variant="secondary" isPending={groups.isFetchingNextPage} onPress={showMore}>
              Show more groups
            </Button>
          )}
        </div>
      )}
    </PageLayout>
  );
}

/**
 * The row header: a link to the group, with what kind of group it is, and whether it's required
 * (for everyone, or for how many people). A secret group the reader isn't in says so, quietly, in
 * place of the name they can't see, and screen readers also hear when it was created, so two such
 * rows never sound the same.
 */
function Name({group}: {group: AdminGroup}) {
  const required = requirementLabel(group);
  const badges = (
    <>
      {group.isCompany && (
        <Badge variant="neutral" size="S">
          Company
        </Badge>
      )}
      {group.isSample && (
        <Badge variant="neutral" size="S">
          Sample
        </Badge>
      )}
      {required && (
        <Badge variant="neutral" size="S">
          {required}
        </Badge>
      )}
    </>
  );
  if (group.isHidden) {
    return (
      <span className={nameCell}>
        <span className={quiet}>
          {groupLabel(group)}
          <VisuallyHidden elementType="span">{`, created ${hiddenCreated(group)}`}</VisuallyHidden>
        </span>
        {badges}
      </span>
    );
  }
  return (
    <span className={nameCell}>
      {/* A deleted group's page is gone until it's restored. */}
      {group.deletedAt ? (
        groupLabel(group)
      ) : (
        <Link href={groupHref(group.id)} isQuiet>
          {groupLabel(group)}
        </Link>
      )}
      {badges}
    </span>
  );
}

/** Active, archived, or deleted with when and by whom. */
function State({group}: {group: AdminGroup}) {
  if (group.deletedAt) {
    return (
      <span className={stateCell}>
        <StatusLight variant="negative">{STATE_LABELS.deleted}</StatusLight>
        <time dateTime={group.deletedAt} className={mono}>
          {formatDateTime(group.deletedAt)}
        </time>
        {group.deletedBy && (
          <span className={mono}>{`by ${group.deletedBy.displayName}`}</span>
        )}
      </span>
    );
  }
  return group.archivedAt ? (
    <StatusLight variant="neutral">{STATE_LABELS.archived}</StatusLight>
  ) : (
    <StatusLight variant="positive">{STATE_LABELS.active}</StatusLight>
  );
}

/** When the latest post was written, briefly; "None" without posts, "Hidden" where it's secret. */
function LastPost({group}: {group: AdminGroup}) {
  if (group.isHidden) return <span className={mono}>Hidden</span>;
  if (!group.lastPostAt) return <span className={mono}>None</span>;
  return (
    <time dateTime={group.lastPostAt} className={mono}>
      {formatRelativeTime(group.lastPostAt)}
    </time>
  );
}
