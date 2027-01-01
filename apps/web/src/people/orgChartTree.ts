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
  /** How many people are still to come, when known (the manager's count says). */
  remaining: number | null;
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

/** The people whose reports the open branches need, each once. */
export function expandedManagers(expanded: Iterable<string>): string[] {
  return [...new Set([...expanded].map(personIdOf))];
}

/** The keys that open a chain (from the top down to a person) all the way to that person. */
export function chainKeys(chain: readonly OrgChartPerson[]): string[] {
  const keys: string[] = [];
  for (const person of chain) keys.push(keyIn(keys.at(-1) ?? null, person.id));
  return keys;
}

interface BuildOptions {
  /** The level of a manager (or of the top, for `null`); `undefined` when not asked for yet. */
  levelOf: (managerId: string | null) => LevelState | undefined;
  /** Keys of the open branches. */
  expanded: ReadonlySet<string>;
  /**
   * Someone to show at the top even if the top hasn't listed them (yet): where the chain of the
   * person being shown starts, which may be on a later page, or not at the top at all.
   */
  extraRoot?: OrgChartPerson | null;
}

/** The rows of the chart, top level first, each open branch holding its own rows. */
export function buildChart({levelOf, expanded, extraRoot = null}: BuildOptions): ChartNode[] {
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
        remaining: reportCount === null ? null : Math.max(0, reportCount - state.people.length)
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
      children: isExpanded ? levelRows(person.id, key, level + 1, person.reportCount, null) : []
    };
  }

  return levelRows(null, null, 1, null, extraRoot);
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
