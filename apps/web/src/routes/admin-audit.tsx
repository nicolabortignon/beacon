import {AUDIT_ACTIONS, type AuditEntry, type UserSummary} from '@beacon/core';
import {getLocalTimeZone, parseDate, today} from '@internationalized/date';
import {
  Button,
  ButtonGroup,
  Cell,
  Column,
  ComboBox,
  ComboBoxItem,
  Content,
  DateRangePicker,
  Dialog,
  DialogContainer,
  Header,
  Heading,
  IllustratedMessage,
  InlineAlert,
  Link,
  Picker,
  PickerItem,
  PickerSection,
  Row,
  TableBody,
  TableHeader,
  TableView,
  Text,
  Tooltip,
  TooltipTrigger
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {queryOptions, useInfiniteQuery, useQuery} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';
import {type ReactNode, useEffect, useRef, useState} from 'react';
import {PageLayout} from '../app/PageLayout';
import {accountsApi} from '../lib/accounts';
import {
  ACTION_KINDS,
  ACTION_LABELS,
  type AuditFilters,
  auditLogQuery,
  detailsText,
  entryLabel,
  entryPrivacy,
  SYSTEM_ACTOR
} from '../lib/auditLog';
import {errorMessage} from '../lib/errors';
import {formatDateTime, formatFullDateTime} from '../lib/format';
import {groupHref, personHref, postHref} from '../lib/links';
import {profileQuery, roleLine} from '../lib/people';
import {useShowMore} from '../lib/useShowMore';
import {MetaButton} from '../ui/MetaButton';
import {measure} from '../ui/layout' with {type: 'macro'};
import {metaFont} from '../ui/meta' with {type: 'macro'};

/** Typing pauses this long before people are searched for the Person filter. */
export const PERSON_SEARCH_DELAY_MS = 300;

/** How Beacon itself is named where a person would be: for what it did with nobody acting. */
const SYSTEM_NAME = 'Beacon';

// Metadata: Geist Mono at a fixed 12px.
const mono = style({
  ...metaFont()
});

// A group's name, with what kind of group it is under it when the entry says.
const groupTarget = style({display: 'flex', flexDirection: 'column', alignItems: 'start', gap: 2});

// The time opens the entry; it looks like the metadata it is. The table cell clips MetaButton's
// wider hit area, so the button itself is at least 24 pixels tall (on touch screens the whole row,
// at least 50 pixels tall, opens the entry too).
const timeButton = style({minHeight: 24});

// Filters sit side by side while they fit, then wrap: S2 fields with their labels on top, lined
// up by their bottoms, where Clear filters (a button without a label) sits too. So none has help
// text under it: "Whose changes to show." under Person once pushed its label above the others.
const filterBar = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'end',
  gap: 16
});

// The table scrolls sideways inside its own region on narrow screens, never the page. Its
// columns' least widths add up to 630px, which fits at 1024px even beside a classic scrollbar
// (688px). Inline-size containment keeps the region's width from depending on the table's,
// whatever sizes the boxes around it.
const tableRegion = style({minWidth: 0, width: 'full', contain: 'inline-size'});

// The "Show more" controls hold a sentence when a page fails: it keeps a readable length on the
// page's whole width.
const readable = style({...measure()});

const facts = style({
  display: 'grid',
  gridTemplateColumns: ['auto', '1fr'],
  columnGap: 16,
  rowGap: 8,
  margin: 0,
  font: 'body'
});
const factName = style({font: 'body', fontWeight: 'bold', color: 'neutral', margin: 0});
const factValue = style({font: 'body', color: 'neutral', margin: 0, minWidth: 0});

const detailsHeading = style({font: 'title', color: 'heading', marginTop: 24, marginBottom: 8});

// The details as recorded, as text. It wraps, so it never needs a scrollbar of its own.
const detailsBlock = style({
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[18px]',
  color: 'neutral',
  backgroundColor: 'layer-1',
  borderRadius: 'default',
  padding: 12,
  margin: 0,
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere'
});

/** The audit log: who changed what, newest first, filtered and a page at a time. */
export function AdminAuditPage() {
  const filters = useSearch({from: '/shell/admin/audit'});
  const navigate = useNavigate({from: '/admin/audit'});
  const log = useInfiniteQuery(auditLogQuery(filters));
  const entries = log.data?.pages.flatMap(page => page.items) ?? [];
  const area = useRef<HTMLDivElement>(null);
  const {showMore, controls} = useShowMore(log, entries, area);
  const [open, setOpen] = useState<AuditEntry | null>(null);
  const isFiltered = Object.values(filters).some(value => value !== undefined);
  const filterArea = useRef<HTMLElement>(null);

  function filter(changes: Partial<AuditFilters>) {
    void navigate({search: current => ({...current, ...changes}), replace: true});
  }
  /** Clears every filter. The button goes with them, so focus moves to the first filter. */
  function clearFilters() {
    void navigate({search: {}, replace: true});
    filterArea.current?.querySelector<HTMLElement>('button, input')?.focus();
  }

  return (
    <PageLayout
      title="Audit log"
      description="Who changed what, newest first. Entries can’t be changed or deleted, and reading them isn’t recorded.">
      <search ref={filterArea} aria-label="Audit log" className={filterBar}>
        <ActionFilter value={filters.action} onChange={action => filter({action})} />
        <PersonFilter value={filters.actor} onChange={actor => filter({actor})} />
        <DateRangePicker
          label="Dates"
          // Room for a whole range, but never wider than a 320px screen leaves.
          styles={style({width: 288, maxWidth: 'full'})}
          value={
            filters.from && filters.to
              ? {start: parseDate(filters.from), end: parseDate(filters.to)}
              : null
          }
          maxValue={today(getLocalTimeZone())}
          onChange={range =>
            filter({from: range?.start.toString(), to: range?.end.toString()})
          }
        />
        {isFiltered && (
          <Button variant="secondary" onPress={clearFilters}>
            Clear filters
          </Button>
        )}
      </search>
      {log.isError && entries.length === 0 ? (
        <IllustratedMessage styles={style({marginY: 32})}>
          <Heading>The audit log couldn’t be loaded</Heading>
          <Content>{errorMessage(log.error)}</Content>
          <ButtonGroup>
            <Button variant="secondary" onPress={() => void log.refetch()}>
              Try again
            </Button>
          </ButtonGroup>
        </IllustratedMessage>
      ) : (
        <div ref={area} className={tableRegion}>
          {/* No `onLoadMore` and no height: the table grows, and "Show more" loads (useShowMore). */}
          <TableView
            aria-label="Audit log"
            overflowMode="wrap"
            loadingState={log.isPending ? 'loading' : 'idle'}
            onAction={key => setOpen(entries.find(entry => entry.id === key) ?? null)}>
            {/* Weighted, so the page's extra width goes to what each change was about, the
                longest values ("Invite for mia.moderator@northwind.…", a group's or an
                announcement's name): the target takes twice the share of who did it and what they
                did. Those are short phrases: a name stops at 280px, and an action at 320px, which
                holds the longest ("Joined a group as an organisation admin") on one line. The
                time keeps its 150 to 170px. */}
            <TableHeader>
              <Column minWidth={150} defaultWidth={170} maxWidth={170}>
                Time
              </Column>
              <Column minWidth={140} defaultWidth="1fr" maxWidth={280}>
                Person
              </Column>
              <Column isRowHeader minWidth={180} defaultWidth="1fr" maxWidth={320}>
                Action
              </Column>
              <Column minWidth={160} defaultWidth="2fr">
                Target
              </Column>
            </TableHeader>
            <TableBody
              items={entries}
              renderEmptyState={() =>
                isFiltered ? (
                  <IllustratedMessage>
                    <Heading>No entries match these filters</Heading>
                    <Content>Try other filters, or clear them to see every entry.</Content>
                  </IllustratedMessage>
                ) : (
                  <IllustratedMessage>
                    <Heading>Nothing has been recorded yet</Heading>
                    <Content>Changes that owners, admins and moderators make appear here.</Content>
                  </IllustratedMessage>
                )
              }>
              {entry => (
                <Row id={entry.id}>
                  <Cell>
                    <EntryTime entry={entry} onOpen={() => setOpen(entry)} />
                  </Cell>
                  <Cell>
                    <Actor actor={entry.actor} />
                  </Cell>
                  <Cell>{entryLabel(entry)}</Cell>
                  <Cell>
                    <Target entry={entry} />
                  </Cell>
                </Row>
              )}
            </TableBody>
          </TableView>
        </div>
      )}
      {log.hasNextPage && (
        <div ref={controls} className={readable}>
          {log.isFetchNextPageError ? (
            <InlineAlert variant="negative">
              <Heading>More entries couldn’t be loaded</Heading>
              <Content>
                {errorMessage(log.error)}{' '}
                <Button variant="secondary" isPending={log.isFetchingNextPage} onPress={showMore}>
                  Try again
                </Button>
              </Content>
            </InlineAlert>
          ) : (
            <Button variant="secondary" isPending={log.isFetchingNextPage} onPress={showMore}>
              Show more entries
            </Button>
          )}
        </div>
      )}
      <DialogContainer onDismiss={() => setOpen(null)}>
        {open && <EntryDetails entry={open} />}
      </DialogContainer>
    </PageLayout>
  );
}

/** Any action, a kind of action, or one action. */
function ActionFilter({
  value,
  onChange
}: {
  value: string | undefined;
  onChange: (action: string | undefined) => void;
}) {
  return (
    <Picker
      label="Action"
      selectedKey={value ?? 'any'}
      onSelectionChange={key => onChange(key === 'any' || key === null ? undefined : String(key))}>
      <PickerItem id="any">Any action</PickerItem>
      <PickerSection id="kinds">
        <Header>
          <Heading>Kinds of action</Heading>
        </Header>
        {ACTION_KINDS.map(kind => (
          <PickerItem key={kind.id} id={kind.id}>
            {kind.label}
          </PickerItem>
        ))}
      </PickerSection>
      <PickerSection id="actions">
        <Header>
          <Heading>Actions</Heading>
        </Header>
        {AUDIT_ACTIONS.map(action => (
          <PickerItem key={action} id={action}>
            {ACTION_LABELS[action]}
          </PickerItem>
        ))}
      </PickerSection>
    </Picker>
  );
}

interface PersonOption {
  id: string;
  name: string;
  description: string;
}

/** The first people matching `q`, for the Person filter. */
function peopleMatching(q: string) {
  return queryOptions({
    queryKey: ['users', 'directory', q, 'first'],
    queryFn: ({signal}) => accountsApi.directory({q: q || undefined, limit: 10}, signal)
  });
}

/**
 * Whose changes to show: anyone in the directory, searched as you type, or Beacon itself. The
 * chosen person's name comes from their profile when the page opens with them in its address.
 */
function PersonFilter({
  value,
  onChange
}: {
  value: string | undefined;
  onChange: (actor: string | undefined) => void;
}) {
  const [picked, setPicked] = useState<PersonOption | null>(null);
  const isPerson = value !== undefined && value !== SYSTEM_ACTOR;
  const profile = useQuery({
    ...profileQuery(value ?? ''),
    enabled: isPerson && picked?.id !== value
  });
  const name =
    value === SYSTEM_ACTOR
      ? SYSTEM_NAME
      : isPerson
        ? picked?.id === value
          ? picked.name
          : profile.data?.displayName
        : undefined;

  // The field shows the chosen name once it's known, and is empty once nobody is chosen.
  const [text, setText] = useState(name ?? '');
  const [shownName, setShownName] = useState(name);
  if (shownName !== name) {
    setShownName(name);
    if (name !== undefined || value === undefined) setText(name ?? '');
  }

  // Searching waits for a pause in typing. The chosen name lists everyone.
  const [q, setQ] = useState('');
  useEffect(() => {
    const next = text.trim() === name ? '' : text.trim();
    if (next === q) return;
    const timer = setTimeout(() => setQ(next), PERSON_SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text, name, q]);
  const people = useQuery(peopleMatching(q));

  const options: PersonOption[] = [
    ...(SYSTEM_NAME.toLowerCase().startsWith(q.toLowerCase())
      ? [{id: SYSTEM_ACTOR, name: SYSTEM_NAME, description: 'Changes nobody made by hand'}]
      : []),
    ...(people.data?.items ?? []).map(person => ({
      id: person.id,
      name: person.displayName,
      description: roleLine(person)
    }))
  ];

  return (
    <ComboBox
      label="Person"
      items={options}
      inputValue={text}
      onInputChange={next => {
        setText(next);
        if (next === '' && value !== undefined) onChange(undefined);
      }}
      selectedKey={value ?? null}
      onSelectionChange={key => {
        const option = options.find(candidate => candidate.id === key);
        if (option) {
          setPicked(option);
          setText(option.name);
          if (option.id !== value) onChange(option.id);
        } else {
          // Leaving the field without choosing: it shows the current choice again.
          setText(name ?? '');
        }
      }}
      loadingState={people.isFetching ? 'filtering' : 'idle'}>
      {option => (
        <ComboBoxItem id={option.id} textValue={option.name}>
          <Text slot="label">{option.name}</Text>
          {option.description && <Text slot="description">{option.description}</Text>}
        </ComboBoxItem>
      )}
    </ComboBox>
  );
}

/** When, briefly; hovering or focusing it shows the moment to the second. Pressing it opens it. */
function EntryTime({entry, onOpen}: {entry: AuditEntry; onOpen: () => void}) {
  const short = formatDateTime(entry.createdAt);
  return (
    <TooltipTrigger placement="bottom">
      <MetaButton styles={timeButton} aria-label={`${short}, show details`} onPress={onOpen}>
        <time dateTime={entry.createdAt}>{short}</time>
      </MetaButton>
      <Tooltip>{formatFullDateTime(entry.createdAt)}</Tooltip>
    </TooltipTrigger>
  );
}

function Actor({actor}: {actor: UserSummary | null}) {
  if (!actor) return <>{SYSTEM_NAME}</>;
  return <Link href={personHref(actor.id)}>{actor.displayName}</Link>;
}

/**
 * What an entry was about: named and linked where that's possible. A group an owner or admin
 * joined says what kind of group it is ("Secret group") under its name.
 */
function Target({entry}: {entry: AuditEntry}): ReactNode {
  const {targetType, targetId, targetLabel, action} = entry;
  switch (targetType) {
    case 'group': {
      const privacy = entryPrivacy(entry);
      let group: ReactNode = 'A group';
      if (entry.targetDeleted) {
        // A deleted group's page is gone until it's restored: its name, without a link.
        group = targetLabel ? `${targetLabel} (deleted group)` : 'A deleted group';
      } else if (targetId && targetLabel) {
        group = <Link href={groupHref(targetId)}>{targetLabel}</Link>;
      }
      return privacy ? (
        <span className={groupTarget}>
          <span>{group}</span>
          <span className={mono}>{privacy}</span>
        </span>
      ) : (
        group
      );
    }
    case 'user':
      return targetId && targetLabel ? (
        <Link href={personHref(targetId)}>{targetLabel}</Link>
      ) : (
        'A person'
      );
    case 'post':
      // A removed post has no page.
      return targetId && action !== 'post.removed' ? (
        <Link href={postHref(targetId)}>A post</Link>
      ) : (
        'A post'
      );
    case 'invite':
      return targetLabel ? `Invite for ${targetLabel}` : 'An invite';
    case 'announcement':
      return targetLabel ? `Announcement: ${targetLabel}` : 'An announcement';
    case 'comment':
      return 'A comment';
    case 'moderation_case':
      return 'A report';
    case 'session':
      return 'A signed-in device';
    case 'instance':
      return 'The organisation';
    default:
      // A kind of target a newer server logs: named as it is.
      return String(targetType);
  }
}

/** One entry in full: every fact, and its details as recorded, as text. */
function EntryDetails({entry}: {entry: AuditEntry}) {
  return (
    <Dialog isDismissible>
      <Heading slot="title">{entryLabel(entry)}</Heading>
      <Content>
        <dl className={facts}>
          <dt className={factName}>When</dt>
          <dd className={factValue}>
            <time dateTime={entry.createdAt}>{formatFullDateTime(entry.createdAt)}</time>
          </dd>
          <dt className={factName}>Who</dt>
          <dd className={factValue}>
            <Actor actor={entry.actor} />
          </dd>
          <dt className={factName}>Target</dt>
          <dd className={factValue}>
            <Target entry={entry} />
            {entry.targetId && (
              <>
                <br />
                <span className={mono}>{`${entry.targetType} ${entry.targetId}`}</span>
              </>
            )}
          </dd>
          <dt className={factName}>IP address</dt>
          <dd className={factValue}>
            {entry.ip ? <span className={mono}>{entry.ip}</span> : 'Not recorded'}
          </dd>
        </dl>
        <section aria-labelledby={`audit-details-${entry.id}`}>
          <h3 id={`audit-details-${entry.id}`} className={detailsHeading}>
            Details
          </h3>
          <pre className={detailsBlock}>{detailsText(entry)}</pre>
        </section>
      </Content>
    </Dialog>
  );
}
