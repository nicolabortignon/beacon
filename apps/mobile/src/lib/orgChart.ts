// The org chart drill-down on mobile (Markab): one screen per person, with the chain above them
// ("Reports to") and their direct reports. How rows read and what pressing them does. Pure, so it
// can be unit-tested in Node.

import type { OrgChartChain, OrgChartPerson } from '@beacon/core';

/** "No direct reports", "1 direct report", "4 direct reports". */
export function reportsText(count: number): string {
  if (count === 0) return 'No direct reports';
  return count === 1 ? '1 direct report' : `${count.toLocaleString('en-GB')} direct reports`;
}

/** "Direct reports (4)" */
export function directReportsHeading(count: number): string {
  return `Direct reports (${count.toLocaleString('en-GB')})`;
}

/** The person a chain leads to: its last entry. Chains are never empty (the API client refuses them). */
export function subjectOf(chain: OrgChartChain): OrgChartPerson {
  return chain.people[chain.people.length - 1]!;
}

/** Everyone above the person, from the top down: the screen's "Reports to". */
export function reportsToOf(chain: OrgChartChain): OrgChartPerson[] {
  return chain.people.slice(0, -1);
}

/** Where pressing a row goes: a manager's own org chart screen, or anyone else's profile. */
export function chartRowAction(person: OrgChartPerson) {
  return person.reportCount > 0
    ? ({ pathname: '/people/org-chart/[id]', params: { id: person.id } } as const)
    : ({ pathname: '/people/[id]', params: { id: person.id } } as const);
}

/** "Ada Lovelace, Analyst, Engines, 4 direct reports": what a screen reader says for a row. */
export function chartRowLabel(person: OrgChartPerson): string {
  const parts = [person.displayName, person.jobTitle, person.department].filter(
    (part): part is string => typeof part === 'string' && part.trim() !== '',
  );
  if (person.reportCount > 0) parts.push(reportsText(person.reportCount));
  return parts.join(', ');
}

export function chartRowHint(person: OrgChartPerson): string {
  return person.reportCount > 0 ? 'Shows their direct reports' : 'Opens their profile';
}
