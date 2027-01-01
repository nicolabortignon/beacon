/**
 * Beacon org chart API (Markab): active people arranged by reporting line, a level at a time.
 *
 * Mirrors the contract in docs/plans/2027-01-01-markab-org-chart.md. orgChart.contract.ts checks
 * that these are exactly the types generated from the server's OpenAPI contract (@beacon/api).
 */

import type { Page } from './accounts';

/** A person in the org chart. */
export interface OrgChartPerson {
  id: string;
  displayName: string;
  jobTitle: string | null;
  department: string | null;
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
