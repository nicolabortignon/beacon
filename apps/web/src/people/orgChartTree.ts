import type {OrgChartPage, OrgChartPerson} from '@beacon/core';

/**
 * The org chart as the tree shows it: the people in view, in reading order, from what has been
 * loaded and which branches are open. Pure, so it can be tested without React.
 *
 * Rows are keyed by their path from the top ("a/b/c"), not by person: a reporting loop (which
 * Beacon can't create, but imported data might) then shows as a branch that can be opened again
 * and again by hand, never as two rows with one key.
 */

/** What's known about one level: the top (`null`) or a manager's direct reports. */
export interface LevelState {
  /** Everyone loaded so far, in order. */
  people: readonly OrgChartPerson[];
  /** The next page's cursor, once every page asked for has arrived; null when there's no more. */
  nextCursor: string | null;
  /** Of the page being fetched, or `ready` when none is. */
  status: 'loading' | 'error' | 'ready';
}

interface NodeBase {
  /** The row's key: its path from the top. */
  key: string;
  /** 1 at the top. */
  level: number;
}

export interface PersonNode extends NodeBase {
  kind: 'person';
  person: OrgChartPerson;
  /** Whether the branch is open (only people with reports have one). */
  expanded: boolean;
  /** The rows in the branch, when it's open. */
  children: ChartNode[];
}

/** "Show more" at the end of a level with more people to load. */
export interface MoreNode extends NodeBase {
  kind: 'more';
  /** Whose level: a manager's ID, or null for the top. */
  managerId: string | null;
  cursor: string;
  /** How many people the level shows so far. */
  shown: number;
  /** How many people the level has in all, when known (the manager's count says). */
  total: number | null;
}

/** A level still loading, or that couldn't be loaded. */
export interface StatusNode extends NodeBase {
  kind: 'loading' | 'error';
  managerId: string | null;
}

export type ChartNode = PersonNode | MoreNode | StatusNode;

const SEPARATOR = '/';

function keyIn(parentKey: string | null, name: string): string {
  return parentKey === null ? name : `${parentKey}${SEPARATOR}${name}`;
}

/** The key of the row that ends a level: loading, an error or "Show more". */
export function tailKey(parentKey: string | null): string {
  return keyIn(parentKey, '~tail');
}

/** The key of `personId`'s row in the level that `tail` (a level's tail key) ends. */
export function siblingKey(tail: string, personId: string): string {
  const cut = tail.lastIndexOf(SEPARATOR);
  return keyIn(cut < 0 ? null : tail.slice(0, cut), personId);
}

/** The person a row's key ends with. */
export function personIdOf(key: string): string {
  return key.slice(key.lastIndexOf(SEPARATOR) + 1);
}

/**
 * The people whose reports the open branches in view need, each once. A branch is in view when
 * every branch above it is open too: one left open under a closed one loads nothing.
 */
export function expandedManagers(expanded: Iterable<string>): string[] {
  const open = new Set(expanded);
  const inView = (key: string): boolean => {
    const cut = key.lastIndexOf(SEPARATOR);
    return cut < 0 || (open.has(key.slice(0, cut)) && inView(key.slice(0, cut)));
  };
  return [...new Set([...open].filter(inView).map(personIdOf))];
}

/** The keys of a chain's rows (from the top down to a person), one per step. */
export function chainKeys(chain: readonly OrgChartPerson[]): string[] {
  const keys: string[] = [];
  for (const person of chain) keys.push(keyIn(keys.at(-1) ?? null, person.id));
  return keys;
}

/**
 * Who to add to which level so a chain shows in full even where its people aren't on the pages
 * loaded so far: its first person at the top (`null`), and each of the others among the reports
 * of the one above them.
 */
export function chainExtras(
  chain: readonly OrgChartPerson[]
): Map<string | null, OrgChartPerson> {
  return new Map(chain.map((person, index) => [index === 0 ? null : chain[index - 1]!.id, person]));
}

/**
 * Whether everything that places the last person of a chain has arrived: the top, and the reports
 * of each person above them, each branch open. If they aren't in the chart by then, they can't be
 * found.
 */
export function chainLevelsReady(
  chain: readonly OrgChartPerson[],
  levelOf: (managerId: string | null) => LevelState | undefined,
  expanded: ReadonlySet<string>
): boolean {
  const keys = chainKeys(chain);
  return (
    levelOf(null)?.status === 'ready' &&
    chain
      .slice(0, -1)
      .every(
        (person, index) => expanded.has(keys[index]!) && levelOf(person.id)?.status === 'ready'
      )
  );
}

interface BuildOptions {
  /** The level of a manager (or of the top, for `null`); `undefined` when not asked for yet. */
  levelOf: (managerId: string | null) => LevelState | undefined;
  /** Keys of the open branches. */
  expanded: ReadonlySet<string>;
  /**
   * Someone to show in a level (by manager, or `null` for the top) even if its pages haven't
   * listed them (yet): the people on the chain of the person being shown, who may be on a later
   * page, or, for the chain's first person, not at the top at all. See `chainExtras`.
   */
  extras?: ReadonlyMap<string | null, OrgChartPerson>;
}

/** The rows of the chart, top level first, each open branch holding its own rows. */
export function buildChart({levelOf, expanded, extras = new Map()}: BuildOptions): ChartNode[] {
  function levelRows(
    managerId: string | null,
    parentKey: string | null,
    level: number,
    reportCount: number | null,
    extra: OrgChartPerson | null
  ): ChartNode[] {
    const state = levelOf(managerId) ?? {people: [], nextCursor: null, status: 'loading'};
    const people = [...state.people];
    if (extra && !people.some(person => person.id === extra.id)) people.push(extra);
    const rows: ChartNode[] = people.map(person => personRow(person, parentKey, level));
    // Loading, error and "Show more" rows share one key, so focus stays on the row while it
    // turns from one into another.
    const tail = tailKey(parentKey);
    if (state.status !== 'ready') {
      rows.push({kind: state.status, key: tail, level, managerId});
    } else if (state.nextCursor !== null) {
      rows.push({
        kind: 'more',
        key: tail,
        level,
        managerId,
        cursor: state.nextCursor,
        shown: people.length,
        total: reportCount
      });
    }
    return rows;
  }

  function personRow(person: OrgChartPerson, parentKey: string | null, level: number): PersonNode {
    const key = keyIn(parentKey, person.id);
    const isExpanded = person.reportCount > 0 && expanded.has(key);
    return {
      kind: 'person',
      key,
      level,
      person,
      expanded: isExpanded,
      children: isExpanded
        ? levelRows(person.id, key, level + 1, person.reportCount, extras.get(person.id) ?? null)
        : []
    };
  }

  return levelRows(null, null, 1, null, extras.get(null) ?? null);
}

/** The result of one page's query, as TanStack Query reports it. */
export interface PageResult {
  status: 'pending' | 'error' | 'success';
  data?: OrgChartPage;
}

/**
 * A level from its pages, in the order they were asked for: everyone up to the first page still
 * on its way or that failed, without repeats (pages shift when people join meanwhile).
 */
export function levelFromPages(pages: readonly PageResult[]): LevelState {
  const people: OrgChartPerson[] = [];
  const seen = new Set<string>();
  let nextCursor: string | null = null;
  for (const page of pages) {
    if (page.status !== 'success' || !page.data) {
      return {people, nextCursor: null, status: page.status === 'error' ? 'error' : 'loading'};
    }
    for (const person of page.data.items) {
      if (seen.has(person.id)) continue;
      seen.add(person.id);
      people.push(person);
    }
    nextCursor = page.data.nextCursor;
  }
  return {people, nextCursor, status: 'ready'};
}
