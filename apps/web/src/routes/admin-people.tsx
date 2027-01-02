import type {AdminPeopleFilters, AdminPerson, OrgRole, UserStatus} from '@beacon/core';
import {
  Badge,
  Button,
  ButtonGroup,
  Cell,
  Column,
  Content,
  Heading,
  IllustratedMessage,
  InlineAlert,
  LinkButton,
  Link,
  Picker,
  PickerItem,
  Row,
  SearchField,
  StatusLight,
  Tab,
  TabList,
  TabPanel,
  TableBody,
  TableHeader,
  TableView,
  Tabs
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useInfiniteQuery} from '@tanstack/react-query';
import {Outlet, useLocation, useNavigate, useSearch} from '@tanstack/react-router';
import {type ReactNode, useEffect, useRef, useState} from 'react';
import {DocumentTitle} from '../app/DocumentTitle';
import {PageHeading} from '../app/PageHeading';
import {PageLayout} from '../app/PageLayout';
import {errorMessage} from '../lib/errors';
import {formatRelativeTime, plural} from '../lib/format';
import {personHref} from '../lib/links';
import {adminPeopleQuery, personName, ROLE_LABELS, STATUS_LABELS} from '../lib/peopleAdmin';
import {isAdminRole, useCurrentUser} from '../lib/session';
import {useAnnounceResults} from '../lib/useAnnounceResults';
import {useShowMore} from '../lib/useShowMore';
import {InviteButton} from '../people-admin/InviteDialog';
import {PersonActions} from '../people-admin/PersonActions';
import {besideFields, filterBar} from '../ui/filterBar';
import {measure, pageInset} from '../ui/layout' with {type: 'macro'};
import {metaFont} from '../ui/meta' with {type: 'macro'};
import {tableHeight} from '../ui/table';

/** Typing pauses this long before the list is searched. */
export const PEOPLE_SEARCH_DELAY_MS = 300;

/** The Admin pages: owners have them all; admins all but those for owners only. */
const ADMIN_PAGES = [
  {href: '/admin/people', label: 'People', isOwnerOnly: false},
  {href: '/admin/groups', label: 'Groups', isOwnerOnly: false},
  {href: '/admin/announcements', label: 'Announcements', isOwnerOnly: false},
  {href: '/moderation', label: 'Reports', isOwnerOnly: false},
  {href: '/admin/organisation', label: 'Organisation', isOwnerOnly: false},
  {href: '/admin/audit', label: 'Audit log', isOwnerOnly: false},
  {href: '/admin/deployment', label: 'Deployment', isOwnerOnly: false},
  {href: '/admin/sample-data', label: 'Sample data', isOwnerOnly: true}
] as const;

// The tabs line up with the page's content edge below them (`pageInset()`, as PageLayout pads the
// page), and never widen the page: S2 folds them into a picker when they don't fit.
const adminTabs = style({width: 'full', minWidth: 0});
const adminTabList = style({
  width: 'full',
  boxSizing: 'border-box',
  ...pageInset(),
  paddingTop: 16
});
// An Admin page is the tab panel: nothing in it may widen the page (layout rule 5). Nor may it hold
// S2 Tabs of its own: S2's Tabs don't nest (Admin's would measure the inner Tabs' hidden copy of
// its tab list, in a <template>, and never fold), so Reports switches Open and Resolved otherwise.
const adminPanel = style({minWidth: 0});

/**
 * Admin is for owners and admins, who get its tabs; anyone else is told so, rather than shown a
 * broken page.
 */
export function AdminLayout() {
  const user = useCurrentUser();
  if (!user) return null;
  if (!isAdminRole(user.orgRole)) {
    return (
      <div
        className={style({
          display: 'flex',
          flexGrow: 1,
          justifyContent: 'center',
          padding: 32
        })}>
        <DocumentTitle page="Admin" />
        <IllustratedMessage>
          <PageHeading>You don’t have access to Admin</PageHeading>
          <Content>
            Admin is for your organisation’s owners and admins. Ask one of them if something needs
            changing.
          </Content>
          <ButtonGroup>
            <LinkButton href="/" variant="secondary">
              Go to Home
            </LinkButton>
          </ButtonGroup>
        </IllustratedMessage>
      </div>
    );
  }
  return <AdminTabs isOwner={user.orgRole === 'owner'} />;
}

/**
 * The Reports pages (the moderation queue and its cases, at `/moderation`): one of Admin's tabs
 * for owners and admins, and on their own for group admins and moderators, who have no Admin.
 */
export function ReportsLayout() {
  const orgRole = useCurrentUser()?.orgRole;
  return isAdminRole(orgRole) ? <AdminTabs isOwner={orgRole === 'owner'} /> : <Outlet />;
}

/**
 * S2 tabs between the Admin pages an owner or admin may use (owners have them all; admins all but
 * those for owners only); each tab opens its page's address, and the page is the tab panel.
 */
function AdminTabs({isOwner}: {isOwner: boolean}) {
  const pathname = useLocation({select: location => location.pathname});
  const navigate = useNavigate();
  const pages = ADMIN_PAGES.filter(page => isOwner || !page.isOwnerOnly);
  // A page's own sub-pages (People › Import people, a report's case) keep its tab.
  const current = pages.find(
    page => pathname === page.href || pathname.startsWith(`${page.href}/`)
  )?.href;
  // A page someone can't use says so itself, without tabs pretending it's one of theirs.
  if (!current) return <Outlet />;
  return (
    <Tabs
      aria-label="Admin"
      styles={adminTabs}
      selectedKey={current}
      // Arrow keys move between tabs; Enter or Space opens one, rather than every tab passed.
      keyboardActivation="manual"
      onSelectionChange={key => {
        if (key !== current) void navigate({to: String(key)});
      }}>
      <div className={adminTabList}>
        <TabList>
          {pages.map(({href, label}) => (
            <Tab key={href} id={href}>
              {label}
            </Tab>
          ))}
        </TabList>
      </div>
      <TabPanel id={current} styles={adminPanel}>
        <Outlet />
      </TabPanel>
    </Tabs>
  );
}

// Metadata: Geist Mono at a fixed 12px. `color` comes after `font` wherever both are set, since
// `font` sets a colour too.
const mono = style({
  ...metaFont(),
  color: 'gray-700'
});

// The table's own text size, quieter: an invited person's address, in place of a name.
const quiet = style({color: 'gray-700'});

// A name with a Sample badge after it: the name is cut short with an ellipsis, so the badge stays
// in view. S2's cells truncate their text, but not inside a row like this one. The padding, taken
// back by the margin, keeps room for the link's focus ring, as S2's cells do.
const nameCell = style({display: 'flex', alignItems: 'center', gap: 8, minWidth: 0});
const nameText = style({truncate: true, minWidth: 0, padding: 4, margin: -4});
// A cell's text cut short with an ellipsis, shown whole on hover through its `title`.
const cutShort = style({display: 'block', truncate: true, minWidth: 0});
const badge = style({flexShrink: 0});

const pageActions = style({display: 'flex', flexWrap: 'wrap', gap: 12});

// Alerts and the "Show more" controls hold sentences: they keep a readable length on the page's
// whole width (S2's InlineAlert has no width of its own).
const readable = style({...measure()});

// The table scrolls sideways inside its own region when its columns need more than the page has
// (at 1024px and on phones), never the page. Its columns' least widths (926px) are more than the
// 704px inside the page's padding at 1024px (688px beside a classic scrollbar), and
// the table once pushed into that padding rather than scrolling. Inline-size containment keeps the
// region's width from depending on the table's, whatever sizes the boxes around it.
const tableRegion = style({minWidth: 0, width: 'full', contain: 'inline-size'});

/**
 * Admin › People (Enif): everyone in the organisation, whatever their status, filtered by what
 * the address says (see peopleFiltersFrom), with inviting and each person's actions.
 */
export function AdminPeoplePage() {
  const user = useCurrentUser();
  const filters = useSearch({from: '/shell/admin/people'});
  const navigate = useNavigate({from: '/admin/people'});
  const people = useInfiniteQuery(adminPeopleQuery(filters));
  const items = people.data?.pages.flatMap(page => page.items) ?? [];
  // Unknown until the first page arrives; until then nobody is taken for the only owner.
  const activeOwners = people.data?.pages.at(-1)?.activeOwners;
  const area = useRef<HTMLDivElement>(null);
  const searchArea = useRef<HTMLElement>(null);
  const {showMore, controls} = useShowMore(people, items, area);
  const isFiltered = Object.values(filters).some(value => value !== undefined);

  function filter(changes: Partial<AdminPeopleFilters>) {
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

  useAnnounceResults(filters, people.isSuccess ? items.length : undefined, people.hasNextPage, {
    none: 'No one matches these filters.',
    some: announcedPeople
  });

  if (!user) return null;
  const isOnlyOwner = user.orgRole === 'owner' && activeOwners === 1;
  return (
    <PageLayout
      title="People"
      description="Everyone in your organisation: invite colleagues, change roles, and deactivate people who leave."
      actions={
        <div className={pageActions}>
          <LinkButton href="/admin/people/import" variant="secondary">
            Import people
          </LinkButton>
          <InviteButton canInviteAdmins={user.orgRole === 'owner'} />
        </div>
      }>
      {isOnlyOwner && (
        <InlineAlert variant="informative" styles={readable}>
          <Heading>You’re the only owner</Heading>
          <Content>
            To hand on ownership or step down, first make someone else an owner: choose Change role
            in their actions.
          </Content>
        </InlineAlert>
      )}
      <search ref={searchArea} aria-label="People" className={filterBar}>
        <SearchFilter
          label="Search people"
          description="Name, email, job title or department."
          value={filters.q}
          onChange={q => filter({q})}
        />
        <Picker
          label="Status"
          selectedKey={filters.status ?? 'any'}
          onSelectionChange={key =>
            filter({
              status: key === 'any' || key === null ? undefined : (key as UserStatus)
            })
          }>
          <PickerItem id="any">Any status</PickerItem>
          <PickerItem id="active">Active</PickerItem>
          <PickerItem id="invited">Invited</PickerItem>
          <PickerItem id="deactivated">Deactivated</PickerItem>
        </Picker>
        <Picker
          label="Role"
          selectedKey={filters.role ?? 'any'}
          onSelectionChange={key =>
            filter({
              role: key === 'any' || key === null ? undefined : (key as OrgRole)
            })
          }>
          <PickerItem id="any">Any role</PickerItem>
          <PickerItem id="owner">Owner</PickerItem>
          <PickerItem id="admin">Admin</PickerItem>
          <PickerItem id="member">Member</PickerItem>
        </Picker>
        {isFiltered && (
          <div className={besideFields}>
            <Button variant="secondary" onPress={clearFilters}>
              Clear filters
            </Button>
          </div>
        )}
      </search>
      {people.isError && items.length === 0 ? (
        <IllustratedMessage styles={style({marginY: 32})}>
          <Heading>People couldn’t be loaded</Heading>
          <Content>{errorMessage(people.error)}</Content>
          <ButtonGroup>
            <Button variant="secondary" onPress={() => void people.refetch()}>
              Try again
            </Button>
          </ButtonGroup>
        </IllustratedMessage>
      ) : (
        <div ref={area} className={tableRegion}>
          {/* No `onLoadMore` and no height: the table grows, and "Show more" loads (useShowMore);
              without rows it has one, for its empty state (ui/table.ts).
              One line per row (S2's `truncate`, its default): long names, addresses, job titles
              and departments end in an ellipsis rather than breaking mid-word, and every row is
              S2's fixed 40px (50px on touch screens), so the table is exactly as tall as its rows.
              Wrapping rows are measured one by one, and S2's virtualizer guesses the height of
              those it hasn't drawn (below the window), which left about 1,150px of empty table
              under the last row. */}
          <TableView
            aria-label="People"
            styles={tableHeight(items.length)}
            overflowMode="truncate"
            loadingState={people.isPending ? 'loading' : 'idle'}>
            {/* The least widths add up to 926px, so every column shows from 1280px (944px of page
                beside the frame's end margin, 927px beside a classic scrollbar; Martin,
                2027-01-02: the table fits at 1280 rather than scroll there), where each column is
                at its least. Names get the most (layout rule 9): 176px, of which a Sample badge
                takes 68 in a sample organisation. The headers fit whole (Switzer 14px bold:
                "Department" 85px, "Actions" 55px, each with 32px of padding), and Role, Status
                and Last active hold their words ("Member", "Deactivated", "5 minutes ago").
                Addresses give way first: 124px, cut short with an ellipsis, whole on hover
                (`title`) and in the row's accessible name. The extra width on wider pages goes
                to names (three shares), then addresses (two), then job titles and departments;
                Role and Actions keep their widths, Status and Last active stop at a width that
                holds their longest. At 1024px (704px) the table scrolls sideways inside its
                region. */}
            <TableHeader>
              <Column isRowHeader minWidth={176} defaultWidth="3fr">
                Name
              </Column>
              <Column minWidth={124} defaultWidth="2fr">
                Email
              </Column>
              <Column minWidth={88} defaultWidth="1fr">
                Job title
              </Column>
              <Column minWidth={118} defaultWidth="1fr">
                Department
              </Column>
              <Column width={85}>Role</Column>
              <Column minWidth={120} maxWidth={128}>
                Status
              </Column>
              <Column minWidth={128} maxWidth={136}>
                Last active
              </Column>
              <Column width={87} align="end">
                Actions
              </Column>
            </TableHeader>
            <TableBody
              items={items}
              renderEmptyState={() =>
                isFiltered ? (
                  <IllustratedMessage>
                    <Heading>No one matches these filters</Heading>
                    <Content>Try other filters, or clear them to see everyone.</Content>
                  </IllustratedMessage>
                ) : (
                  <IllustratedMessage>
                    <Heading>No one here yet</Heading>
                    <Content>People you invite appear here.</Content>
                  </IllustratedMessage>
                )
              }>
              {person => (
                <Row id={person.id}>
                  <Cell>
                    <Name person={person} isYou={person.id === user.id} />
                  </Cell>
                  <Cell>
                    <span className={cutShort} title={person.email}>
                      {person.email}
                    </span>
                  </Cell>
                  <Cell>{person.jobTitle ?? ''}</Cell>
                  <Cell>{person.department ?? ''}</Cell>
                  <Cell>{ROLE_LABELS[person.orgRole]}</Cell>
                  <Cell>
                    <Status person={person} />
                  </Cell>
                  <Cell>
                    <LastActive at={person.lastActiveAt} />
                  </Cell>
                  <Cell align="end">
                    <PersonActions
                      reader={user}
                      person={person}
                      // Rows come with a page, so the count is known by now.
                      activeOwners={activeOwners ?? 0}
                      onSettled={keepFocus}
                    />
                  </Cell>
                </Row>
              )}
            </TableBody>
          </TableView>
        </div>
      )}
      {people.hasNextPage && (
        <div ref={controls} className={readable}>
          {people.isFetchNextPageError ? (
            <InlineAlert variant="negative">
              <Heading>More people couldn’t be loaded</Heading>
              <Content>
                {errorMessage(people.error)}{' '}
                <Button
                  variant="secondary"
                  isPending={people.isFetchingNextPage}
                  onPress={showMore}>
                  Try again
                </Button>
              </Content>
            </InlineAlert>
          ) : (
            <Button variant="secondary" isPending={people.isFetchingNextPage} onPress={showMore}>
              Show more people
            </Button>
          )}
        </div>
      )}
    </PageLayout>
  );
}

/**
 * An Admin page's search, which waits for a pause in typing before it changes the address. Used
 * by People and Groups.
 */
export function SearchFilter({
  label,
  description,
  value,
  onChange
}: {
  label: string;
  description: string;
  value: string | undefined;
  onChange: (q: string | undefined) => void;
}) {
  const [text, setText] = useState(value ?? '');
  // Cleared from outside ("Clear filters"): the field empties too.
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    if ((value ?? '') !== text.trim()) setText(value ?? '');
  }
  useEffect(() => {
    const next = text.trim() || undefined;
    if (next === value) return;
    const timer = setTimeout(() => onChange(next), PEOPLE_SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text, value, onChange]);
  return (
    <SearchField
      label={label}
      description={description}
      value={text}
      maxLength={100}
      onChange={setText}
      onSubmit={next => onChange(next.trim() || undefined)}
      styles={style({flexGrow: 1, minWidth: 0, maxWidth: 360})}
    />
  );
}

/** How many people the filters found, for the shared announcer. */
function announcedPeople(count: number): string {
  return plural(count, 'person', 'people');
}

/** The row header: a link to the profile for people who have joined. */
function Name({person, isYou}: {person: AdminPerson; isYou: boolean}): ReactNode {
  const name = personName(person);
  const label = isYou ? `${name} (you)` : name;
  if (person.status === 'invited') {
    // Until they have a name, they're known by their email address.
    return person.displayName ? label : <span className={quiet}>{person.email}</span>;
  }
  return (
    <span className={nameCell}>
      <span className={nameText} title={label}>
        <Link href={personHref(person.id)} isQuiet>
          {label}
        </Link>
      </span>
      {person.isSample && (
        <Badge variant="neutral" size="S" styles={badge}>
          Sample
        </Badge>
      )}
    </span>
  );
}

/** The person's status, in words and colour; an invited person's link that stopped, as such. */
function Status({person}: {person: AdminPerson}) {
  switch (person.status) {
    case 'active':
      return <StatusLight variant="positive">{STATUS_LABELS.active}</StatusLight>;
    case 'deactivated':
      return <StatusLight variant="neutral">{STATUS_LABELS.deactivated}</StatusLight>;
    case 'invited':
      return person.invite && !person.invite.usable ? (
        <StatusLight variant="notice">Link expired</StatusLight>
      ) : (
        <StatusLight variant="informative">{STATUS_LABELS.invited}</StatusLight>
      );
  }
}

/** When they last used Beacon, briefly ("5 minutes ago", "3 Jan 2027"). */
function LastActive({at}: {at: string | null}) {
  if (!at) return <span className={mono}>Not known</span>;
  return (
    <time dateTime={at} className={mono}>
      {formatRelativeTime(at)}
    </time>
  );
}
