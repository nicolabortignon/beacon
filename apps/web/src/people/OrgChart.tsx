import type {OrgChartPerson} from '@beacon/core';
import {
  Button as S2Button,
  ButtonGroup,
  Content,
  Heading,
  IllustratedMessage,
  InlineAlert,
  ProgressCircle,
  SegmentedControl,
  SegmentedControlItem
} from '@react-spectrum/s2';
import ChevronDown from '@react-spectrum/s2/icons/ChevronDown';
import ChevronRight from '@react-spectrum/s2/icons/ChevronRight';
import {focusRing, iconStyle, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useQueries, useQuery, useQueryClient} from '@tanstack/react-query';
import {
  type CSSProperties,
  type ReactElement,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import {
  Button,
  Collection,
  type Key,
  Tree,
  TreeItem,
  TreeItemContent,
  type TreeItemRenderProps
} from 'react-aria-components';
import {Initials} from '../app/Initials';
import {PAGE_HEADING_ID} from '../app/PageHeading';
import {errorMessage} from '../lib/errors';
import {plural} from '../lib/format';
import {problemOf} from '../lib/http';
import {personHref} from '../lib/links';
import {useMediaQuery} from '../ui/useMediaQuery';
import {orgChartChainQuery, orgChartLevelQuery} from './orgChartApi';
import {
  AVATAR_MIN_WIDTH,
  type Box,
  CARD_HEIGHT,
  type ChartLayout,
  layoutChart,
  type LayoutMode,
  ROW_HEIGHT
} from './orgChartLayout';
import {
  buildChart,
  type ChartNode,
  chainExtras,
  chainKeys,
  chainLevelsReady,
  expandedManagers,
  type LevelState,
  levelFromPages,
  type MoreNode,
  type PageResult,
  type PersonNode,
  siblingKey,
  type StatusNode
} from './orgChartTree';

/** The key the top level's extra pages are kept under. */
const TOP = '~top';

/** Layout units are medium-scale pixels: touch screens get S2's larger scale. */
function scaled(value: number): string {
  return `calc(${value}px * var(--s2-scale, 1))`;
}

/**
 * A row's place. Its height is its content's, from `minHeight` up: the chart measures it once
 * drawn and lays the rows out again, so text that wraps or grows (text-only zoom, text spacing)
 * is never cut off.
 */
function position(box: Box | undefined, minHeight: number): CSSProperties {
  if (!box) return {display: 'none'};
  return {
    position: 'absolute',
    left: scaled(box.x),
    top: scaled(box.y),
    width: scaled(box.width),
    minHeight: scaled(minHeight)
  };
}

const section = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 16,
  paddingTop: 16,
  minWidth: 0
});

const toolbar = style({display: 'flex', justifyContent: 'end'});

// Only the chart scrolls, and only sideways, when it's wider than the page: the page itself grows
// downwards with it, so the version stays at the bottom.
const scroller = style({position: 'relative', overflowX: 'auto', overflowY: 'hidden'});

const lines = style({
  position: 'absolute',
  top: 0,
  left: 0,
  pointerEvents: 'none',
  // Lines show structure, so they keep 3:1 against the page in both themes.
  color: 'gray-600'
});

const tree = style({position: 'relative', outlineStyle: 'none'});

const card = style<TreeItemRenderProps & {isTarget: boolean}>({
  ...focusRing(),
  display: 'flex',
  alignItems: 'start',
  gap: 12,
  padding: 12,
  boxSizing: 'border-box',
  borderRadius: 'lg',
  borderStyle: 'solid',
  borderWidth: {default: 1, isTarget: 2},
  borderColor: {
    default: 'gray-300',
    isHovered: 'gray-400',
    isTarget: 'gray-800',
    forcedColors: 'ButtonBorder'
  },
  backgroundColor: {default: 'layer-2', isHovered: 'gray-75', isPressed: 'gray-100'},
  color: 'neutral',
  cursor: 'default',
  transition: 'default'
});

const cardText = style({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'start',
  gap: 2,
  minWidth: 0,
  flexGrow: 1
});

// Names and jobs wrap rather than truncate, so all of them shows; the card grows to fit.
const name = style({
  font: 'ui',
  fontWeight: 'bold',
  color: 'neutral',
  overflowWrap: 'anywhere',
  maxWidth: 'full'
});

const roleText = style({font: 'ui', color: 'gray-700', overflowWrap: 'anywhere', maxWidth: 'full'});

// The number of reports is a value: Geist Mono at 12px.
const reportsButton = style({
  ...focusRing(),
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  marginTop: 4,
  minHeight: 24,
  paddingStart: 4,
  paddingEnd: 8,
  borderWidth: 0,
  borderRadius: 'default',
  backgroundColor: {default: 'gray-100', isHovered: 'gray-200', isPressed: 'gray-300'},
  color: 'neutral',
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  cursor: 'default'
});

const statusRow = style<TreeItemRenderProps & {isAction: boolean}>({
  ...focusRing(),
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  paddingX: 12,
  paddingY: 8,
  boxSizing: 'border-box',
  borderRadius: 'lg',
  borderStyle: 'dashed',
  borderWidth: 1,
  borderColor: 'gray-400',
  backgroundColor: {
    default: 'transparent',
    isAction: {default: 'transparent', isHovered: 'gray-100', isPressed: 'gray-200'}
  },
  font: 'ui',
  color: 'neutral',
  cursor: 'default'
});

const negative = style({font: 'ui', color: 'negative'});

/** "Ada Lovelace, Analyst, Engines, 4 reports": what the card says, in one label. */
function personLabel(person: OrgChartPerson): string {
  return [
    person.displayName,
    person.jobTitle,
    person.department,
    person.reportCount > 0 ? plural(person.reportCount, 'report', 'reports') : null
  ]
    .filter(Boolean)
    .join(', ');
}

/**
 * "Show 147 more of 150". React Aria counts this row in its level's set size ("4 of 4" for three
 * people and it), so it says how many people the level really has; at the top, where that isn't
 * known, how many are shown.
 */
function moreLabel({shown, total}: MoreNode): string {
  return total !== null && total > shown
    ? `Show ${total - shown} more of ${total}`
    : `Show more people, ${shown} shown`;
}

/**
 * Type-ahead finds rows by the start of their `textValue`. Rows that aren't people get one no
 * name starts with, so typing "sh" finds Shira, not "Show more"; their `aria-label` is what
 * screen readers hear.
 */
function notAName(label: string): string {
  return `\u2026 ${label}`;
}

interface LevelRequest {
  managerId: string | null;
  cursor: string | null;
}

/** Each level (by manager, or TOP) from the results of its pages' queries, in order. */
function levelsOf(
  requests: readonly LevelRequest[],
  results: readonly PageResult[]
): Map<string, LevelState> {
  const pagesOf = new Map<string, PageResult[]>();
  requests.forEach(({managerId}, index) => {
    const key = managerId ?? TOP;
    pagesOf.set(key, [...(pagesOf.get(key) ?? []), results[index]!]);
  });
  return new Map([...pagesOf].map(([key, pages]) => [key, levelFromPages(pages)]));
}

interface OrgChartProps {
  /** A person to show: their chain opened, and them in view. */
  focus?: string;
}

/**
 * The org chart: everyone active, by reporting line, as a React Aria tree. The layouts only place
 * the tree's rows; keyboard, screen reader and reading order are the tree's. Levels load a page at
 * a time as branches open.
 */
export function OrgChart({focus}: OrgChartProps) {
  const isWide = useMediaQuery('(min-width: 768px)', true);
  const [chosenMode, setChosenMode] = useState<LayoutMode | null>(null);
  const mode: LayoutMode = chosenMode ?? (isWide ? 'chart' : 'list');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  // Cursors of the pages asked for after each level's first, by manager (or TOP).
  const [morePages, setMorePages] = useState<Record<string, string[]>>({});
  const queryClient = useQueryClient();

  // Where the person to show sits; their chain opens once it arrives, down to them, and their own
  // branch if they have reports. Each person on it is added to their level until its pages list
  // them, so the chain shows however far down a big level they are.
  const chain = useQuery({...orgChartChainQuery(focus ?? ''), enabled: Boolean(focus)});
  const chainPeople = focus ? chain.data?.people : undefined;
  const targetKey = chainPeople ? (chainKeys(chainPeople).at(-1) ?? null) : null;
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  if (chainPeople && targetKey !== null && openedFor !== targetKey) {
    setOpenedFor(targetKey);
    const keys = chainKeys(chainPeople).filter((_, index) => chainPeople[index]!.reportCount > 0);
    setExpanded(previous => new Set([...previous, ...keys]));
  }
  const extras = useMemo(() => chainExtras(chainPeople ?? []), [chainPeople]);

  // One query per page of every level in view: the top, and each open branch under open ones.
  const requests = [null, ...expandedManagers(expanded)].flatMap(managerId =>
    [null, ...(morePages[managerId ?? TOP] ?? [])].map(cursor => ({managerId, cursor}))
  );
  const results = useQueries({
    queries: requests.map(({managerId, cursor}) => orgChartLevelQuery(managerId, cursor))
  });
  // What the queries have brought, rebuilt only when one of them changes.
  const signature = requests
    .map(({managerId, cursor}, index) => {
      const result = results[index]!;
      return `${managerId ?? TOP}:${cursor ?? ''}:${result.status}:${result.dataUpdatedAt}`;
    })
    .join(' ');
  const levels = useMemo(
    () => levelsOf(requests, results),
    // The signature stands for `requests` and `results`, which are new arrays every render.
    [signature]
  );
  const nodes = useMemo(
    () => buildChart({levelOf: managerId => levels.get(managerId ?? TOP), expanded, extras}),
    [levels, expanded, extras]
  );

  const chartArea = useRef<HTMLDivElement | null>(null);
  const [areaElement, setAreaElement] = useState<HTMLDivElement | null>(null);
  const chartAreaRef = useCallback((element: HTMLDivElement | null) => {
    chartArea.current = element;
    setAreaElement(element);
  }, []);
  const {available, heights} = useChartMeasurements(areaElement);
  const layout = useMemo(
    () => layoutChart(nodes, mode, {available: mode === 'list' ? available : undefined, heights}),
    [nodes, mode, available, heights]
  );

  /** Loads a level's failed pages again. */
  function retry(key: string) {
    requests.forEach(({managerId}, index) => {
      const result = results[index]!;
      if ((managerId ?? TOP) === key && result.isError) void result.refetch();
    });
  }

  function showMore(node: MoreNode) {
    const key = node.managerId ?? TOP;
    setAfterMore({tail: node.key, level: key, index: levels.get(key)?.people.length ?? 0});
    setMorePages(previous => {
      const cursors = previous[key] ?? [];
      return cursors.includes(node.cursor) ? previous : {...previous, [key]: [...cursors, node.cursor]};
    });
  }

  useRevealTarget(chartArea, targetKey, layout);
  // Everything that should place the person has arrived, and they still aren't in the chart (their
  // place changed since the chain loaded, say).
  const isLost =
    chainPeople !== undefined &&
    !chain.isError &&
    targetKey !== null &&
    !layout.boxes.has(targetKey) &&
    chainLevelsReady(chainPeople, managerId => levels.get(managerId ?? TOP), expanded);

  // After "Show more", focus moves to the first person the page added, as long as it's still on
  // the level's last row (which shows "Loading people…" meanwhile) or went with it. If the page
  // failed, the row says so and keeps focus.
  const [afterMore, setAfterMore] = useState<{tail: string; level: string; index: number} | null>(
    null
  );
  const arrived = afterMore ? levels.get(afterMore.level) : undefined;
  if (afterMore && arrived?.status === 'error') setAfterMore(null);
  const firstNew =
    afterMore && arrived?.status === 'ready' ? arrived.people[afterMore.index] : undefined;
  const firstNewKey = afterMore && firstNew ? siblingKey(afterMore.tail, firstNew.id) : null;
  useEffect(() => {
    if (!afterMore || !arrived || arrived.status !== 'ready') return;
    if (!firstNewKey) {
      setAfterMore(null);
      return;
    }
    return focusRowWhenDrawn(chartArea, firstNewKey, {
      shouldFocus: () => {
        const active = document.activeElement;
        return !active || active === document.body || Boolean(chartArea.current?.contains(active));
      },
      onDone: () => setAfterMore(null)
    });
  }, [afterMore, arrived, firstNewKey]);

  const top = levels.get(TOP);
  if (top?.status === 'error' && top.people.length === 0) {
    return (
      <div className={section}>
        <IllustratedMessage styles={style({marginY: 32})}>
          <Heading>The org chart couldn’t be loaded</Heading>
          <Content>{errorMessage(results[0]?.error)}</Content>
          <ButtonGroup>
            <S2Button variant="secondary" onPress={() => retry(TOP)}>
              Try again
            </S2Button>
          </ButtonGroup>
        </IllustratedMessage>
      </div>
    );
  }
  // Managers come first at the top, so when the first person there has no reports, nobody has.
  const isFlat = top?.people[0]?.reportCount === 0;

  function renderNode(node: ChartNode): ReactElement {
    switch (node.kind) {
      case 'person':
        return (
          <PersonRow
            key={node.key}
            node={node}
            box={layout.boxes.get(node.key)}
            isTarget={node.key === targetKey}
            renderChild={renderNode}
            layout={layout}
          />
        );
      case 'more':
        return (
          <TreeItem
            key={node.key}
            id={node.key}
            textValue={notAName(moreLabel(node))}
            aria-label={moreLabel(node)}
            onAction={() => showMore(node)}
            style={position(layout.boxes.get(node.key), ROW_HEIGHT)}
            className={renderProps => statusRow({...renderProps, isAction: true})}>
            <TreeItemContent>{moreLabel(node)}</TreeItemContent>
          </TreeItem>
        );
      default:
        return (
          <StatusRow
            key={node.key}
            node={node}
            box={layout.boxes.get(node.key)}
            retry={() => retry(node.managerId ?? TOP)}
          />
        );
    }
  }

  return (
    <div className={section}>
      <div className={toolbar}>
        <SegmentedControl
          aria-label="Layout"
          selectedKey={mode}
          onSelectionChange={key => setChosenMode(key === 'list' ? 'list' : 'chart')}>
          <SegmentedControlItem id="chart">Chart</SegmentedControlItem>
          <SegmentedControlItem id="list">List</SegmentedControlItem>
        </SegmentedControl>
      </div>
      {focus && chain.isError && <FocusNotFound error={chain.error} retry={() => void chain.refetch()} />}
      {isLost && (
        <FocusNotFound
          error={null}
          retry={() => void queryClient.invalidateQueries({queryKey: ['org-chart']})}
        />
      )}
      {isFlat && (
        <InlineAlert variant="informative">
          <Heading>No reporting lines yet</Heading>
          <Content>
            Nobody in Beacon has a manager set, so everyone is at the top. Managers come from your
            organisation’s directory.
          </Content>
        </InlineAlert>
      )}
      <div className={scroller} ref={chartAreaRef}>
        <svg
          aria-hidden="true"
          focusable="false"
          className={lines}
          style={{width: scaled(layout.width), height: scaled(layout.height)}}
          viewBox={`0 0 ${layout.width} ${layout.height}`}>
          {layout.connectors.map((path, index) => (
            <path
              key={index}
              d={path}
              fill="none"
              stroke="currentColor"
              strokeWidth={1.5}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        <Tree
          aria-label="Org chart"
          items={nodes}
          dependencies={[layout, targetKey]}
          expandedKeys={expanded}
          onExpandedChange={(keys: Set<Key>) => setExpanded(new Set([...keys].map(String)))}
          className={tree}
          style={{width: scaled(layout.width), height: scaled(layout.height)}}>
          {renderNode}
        </Tree>
      </div>
    </div>
  );
}

interface PersonRowProps {
  node: PersonNode;
  box: Box | undefined;
  isTarget: boolean;
  renderChild: (node: ChartNode) => ReactElement;
  layout: ChartLayout;
}

/** A person's card: a link to their profile, and a button that opens or closes their branch. */
function PersonRow({node, box, isTarget, renderChild, layout}: PersonRowProps) {
  const {person} = node;
  // Narrow cards (the list on a small screen) give the initials' room to the name and job.
  const showInitials = (box?.width ?? Infinity) >= AVATAR_MIN_WIDTH;
  return (
    <TreeItem
      id={node.key}
      textValue={person.displayName}
      aria-label={personLabel(person)}
      href={personHref(person.id)}
      hasChildItems={person.reportCount > 0}
      style={position(box, CARD_HEIGHT)}
      className={renderProps => card({...renderProps, isTarget})}>
      <TreeItemContent>
        {({isExpanded}) => (
          <>
            {showInitials && <Initials name={person.displayName} id={person.id} />}
            <div className={cardText}>
              <span className={name}>{person.displayName}</span>
              <RoleText person={person} />
              {person.reportCount > 0 && (
                <Button slot="chevron" className={reportsButton}>
                  {isExpanded ? (
                    <ChevronDown styles={iconStyle({size: 'XS'})} />
                  ) : (
                    <ChevronRight styles={iconStyle({size: 'XS'})} />
                  )}
                  <span>{plural(person.reportCount, 'report', 'reports')}</span>
                </Button>
              )}
            </div>
          </>
        )}
      </TreeItemContent>
      {node.children.length > 0 && (
        <Collection items={node.children} dependencies={[layout]}>
          {renderChild}
        </Collection>
      )}
    </TreeItem>
  );
}

/**
 * "Analyst · Engines". The dot is for the eye only: the card's label, which screen readers hear,
 * separates them with a comma.
 */
function RoleText({person: {jobTitle, department}}: {person: OrgChartPerson}) {
  if (!jobTitle && !department) return null;
  return (
    <span className={roleText}>
      {jobTitle}
      {jobTitle && department && (
        <>
          <span aria-hidden="true"> ·</span>{' '}
        </>
      )}
      {department}
    </span>
  );
}

/** A level still loading, or one that couldn't be loaded (which "Try again" loads again). */
function StatusRow({node, box, retry}: {node: StatusNode; box: Box | undefined; retry?: () => void}) {
  const failed = node.kind === 'error';
  const label = failed ? 'These people couldn’t be loaded. Try again' : 'Loading people…';
  return (
    <TreeItem
      id={node.key}
      textValue={notAName(label)}
      aria-label={label}
      onAction={failed ? retry : undefined}
      style={position(box, ROW_HEIGHT)}
      className={renderProps => statusRow({...renderProps, isAction: failed})}>
      <TreeItemContent>
        {failed ? (
          <span className={negative}>These people couldn’t be loaded. Try again</span>
        ) : (
          <>
            <ProgressCircle isIndeterminate size="S" aria-label="Loading people" />
            <span>Loading people…</span>
          </>
        )}
      </TreeItemContent>
    </TreeItem>
  );
}

/**
 * The person to show isn't in the chart: they've left or the link is wrong (404), their chain
 * couldn't be loaded (`error`), or, with no error, the chart's levels arrived without them.
 */
function FocusNotFound({error, retry}: {error: Error | null; retry: () => void}) {
  const notFound = error !== null && problemOf(error)?.status === 404;
  return (
    <InlineAlert variant="notice">
      <Heading>
        {notFound ? 'This person isn’t in the org chart' : 'This person couldn’t be found in the chart'}
      </Heading>
      <Content>
        {notFound
          ? 'They may have left the organisation, or the link is wrong.'
          : error
            ? errorMessage(error)
            : 'Their place in the organisation may have changed since the chart loaded.'}
        {!notFound && (
          <>
            {' '}
            <S2Button variant="secondary" onPress={retry}>
              Try again
            </S2Button>
          </>
        )}
      </Content>
    </InlineAlert>
  );
}

/**
 * Measures the chart area once it's drawn: the width it has, and each row's height, in layout
 * units (CSS pixels over `--s2-scale`). The list layout fits its cards to the width, and both
 * layouts place rows by their real heights. Before anything is measured (and in tests, where
 * nothing has a size), `available` is undefined and `heights` empty.
 */
function useChartMeasurements(area: HTMLElement | null) {
  const [available, setAvailable] = useState<number | undefined>(undefined);
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(() => new Map());
  useLayoutEffect(() => {
    if (!area || typeof ResizeObserver === 'undefined') return;
    const scale = () =>
      Number.parseFloat(getComputedStyle(area).getPropertyValue('--s2-scale')) || 1;
    const measureWidth = () => {
      if (area.clientWidth > 0) setAvailable(area.clientWidth / scale());
    };
    const measureRows = (rows: readonly Element[]) => {
      if (rows.length === 0) return;
      const factor = scale();
      setHeights(previous => {
        let next: Map<string, number> | null = null;
        for (const row of rows) {
          const key = row instanceof HTMLElement ? row.dataset.key : undefined;
          const height = row.getBoundingClientRect().height / factor;
          if (!key || !row.isConnected || height <= 0) continue;
          if (Math.abs((previous.get(key) ?? 0) - height) < 0.5) continue;
          next ??= new Map(previous);
          next.set(key, height);
        }
        return next ?? previous;
      });
    };
    const observer = new ResizeObserver(entries => {
      if (entries.some(entry => entry.target === area)) measureWidth();
      measureRows(entries.map(entry => entry.target).filter(target => target !== area));
    });
    observer.observe(area);
    // Rows come and go as branches open and levels load: watch each one while it's there.
    const watched = new Set<Element>();
    const watchRows = () => {
      const rows = new Set(area.querySelectorAll('[role="row"]'));
      for (const row of watched) {
        if (rows.has(row)) continue;
        observer.unobserve(row);
        watched.delete(row);
      }
      for (const row of rows) {
        if (watched.has(row)) continue;
        observer.observe(row);
        watched.add(row);
      }
    };
    watchRows();
    const mutations = new MutationObserver(watchRows);
    mutations.observe(area, {childList: true, subtree: true});
    measureWidth();
    return () => {
      mutations.disconnect();
      observer.disconnect();
    };
  }, [area]);
  return {available, heights};
}

interface FocusRowOptions {
  /** Asked once the row is there: whether to focus it (the reader may have moved on). */
  shouldFocus: () => boolean;
  /** Scrolls the row into view first. */
  scroll?: boolean;
  /** Called once the row has been found, or given up on. */
  onDone?: () => void;
}

/**
 * Focuses the row for `key` in `area` once the tree has drawn it: it draws new rows a moment after
 * it gets them, so this waits a few frames. Returns a function that stops waiting.
 */
function focusRowWhenDrawn(
  area: RefObject<HTMLElement | null>,
  key: string,
  {shouldFocus, scroll = false, onDone}: FocusRowOptions
): () => void {
  let frame = 0;
  let framesLeft = 10;
  const attempt = () => {
    const rows = area.current?.querySelectorAll<HTMLElement>('[role="row"]') ?? [];
    const row = [...rows].find(element => element.dataset.key === key);
    if (!row && framesLeft-- > 0) {
      frame = requestAnimationFrame(attempt);
      return;
    }
    if (row) {
      if (scroll) row.scrollIntoView({block: 'center', inline: 'center'});
      if (shouldFocus()) row.focus();
    }
    onDone?.();
  };
  attempt();
  return () => cancelAnimationFrame(frame);
}

/**
 * Once the person to show is in the chart, scrolls them into view and, unless the reader has
 * already moved focus somewhere (the page heading has it after arriving), focuses their card.
 * Once per person.
 */
function useRevealTarget(
  area: RefObject<HTMLElement | null>,
  targetKey: string | null,
  layout: ChartLayout
) {
  const revealed = useRef<string | null>(null);
  const isPlaced = targetKey !== null && layout.boxes.has(targetKey);
  useEffect(() => {
    if (!isPlaced || targetKey === null || revealed.current === targetKey) return;
    revealed.current = targetKey;
    return focusRowWhenDrawn(area, targetKey, {
      shouldFocus: () => {
        const active = document.activeElement;
        return !active || active === document.body || active.id === PAGE_HEADING_ID;
      },
      scroll: true
    });
  }, [area, isPlaced, targetKey]);
}
