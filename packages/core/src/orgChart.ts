/**
 * Beacon org chart API (Markab): active people arranged by reporting line, a level at a time.
 *
 * Mirrors the contract in docs/plans/2027-01-01-markab-org-chart.md. orgChart.contract.ts checks
 * that these are exactly the types generated from the server's OpenAPI contract (@beacon/api).
 */

import type { Page, PersonPhoto } from './accounts';

/** A person in the org chart. */
export interface OrgChartPerson {
  id: string;
  displayName: string;
  jobTitle: string | null;
  department: string | null;
  photo: PersonPhoto | null;
  /** Active people who report to them directly. */
  reportCount: number;
}

/**
 * A page of one level: `GET /org-chart` (the top: people without an active manager, those with
 * reports first, then by name) or `GET /org-chart/{id}/reports` (a person's direct reports, by
 * name).
 */
export type OrgChartPage = Page<OrgChartPerson>;

/** `GET /org-chart/{id}/chain`: where a person sits. */
export interface OrgChartChain {
  /**
   * From the highest manager reachable down to the person, who comes last. It stops at someone
   * without an active manager, before meeting anyone twice, or after 64 people.
   */
  people: OrgChartPerson[];
}

/** A row of a profile's reporting line: a manager, or a button standing in for hidden ones. */
export type ReportingLineRow<P> =
  | { kind: 'person'; person: P }
  | { kind: 'more'; count: number };

/** A reporting line of at most this many managers shows in full; a longer one collapses. */
export const REPORTING_LINE_IN_FULL = 4;

/**
 * The managers above a person, from their chain (`GET /org-chart/{id}/chain`), which ends with
 * them: top first, their direct manager last. Null when the chain doesn't end with them, which
 * only a malformed answer does.
 */
export function managersFromChain<P extends { id: string }>(
  chain: readonly P[],
  personId: string,
): P[] | null {
  return chain.at(-1)?.id === personId ? chain.slice(0, -1) : null;
}

/**
 * The rows a profile's reporting line shows, top first: every manager when there are at most
 * {@link REPORTING_LINE_IN_FULL} or the line is `expanded`; otherwise the top, a row standing in
 * for the managers in between, then the two nearest.
 */
export function reportingLineRows<P>(
  managers: readonly P[],
  expanded: boolean,
): ReportingLineRow<P>[] {
  const person = (manager: P): ReportingLineRow<P> => ({ kind: 'person', person: manager });
  if (expanded || managers.length <= REPORTING_LINE_IN_FULL) return managers.map(person);
  const [top] = managers;
  const nearest = managers.slice(-2);
  return [
    person(top as P),
    { kind: 'more', count: managers.length - 3 },
    ...nearest.map(person),
  ];
}

/** "Show 3 more managers": the label of a reporting line's collapsed row. */
export function moreManagersLabel(count: number): string {
  return count === 1 ? 'Show 1 more manager' : `Show ${count} more managers`;
}
