import type { OrgChartPerson } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { chartRowAction, chartRowHint, chartRowLabel, directReportsHeading, reportsText, reportsToOf, subjectOf } from './orgChart';

const person = (name: string, reportCount: number, job: Partial<OrgChartPerson> = {}): OrgChartPerson => ({
  id: name.toLowerCase().replace(/\s+/g, '-'),
  displayName: name,
  jobTitle: null,
  department: null,
  photo: null,
  reportCount,
  ...job,
});

const ceo = person('Zara Chief', 8, { jobTitle: 'Chief Executive' });
const vp = person('Victor Vice', 5);
const ada = person('Ada Lovelace', 4, { jobTitle: 'Analyst', department: 'Engines' });
const ben = person('Ben Okafor', 0, { jobTitle: 'Designer' });

describe('reportsText', () => {
  it('counts direct reports in words', () => {
    expect(reportsText(0)).toBe('No direct reports');
    expect(reportsText(1)).toBe('1 direct report');
    expect(reportsText(4)).toBe('4 direct reports');
    expect(reportsText(1200)).toBe('1,200 direct reports');
  });
});

describe('directReportsHeading', () => {
  it('names the section with the count', () => {
    expect(directReportsHeading(4)).toBe('Direct reports (4)');
    expect(directReportsHeading(1200)).toBe('Direct reports (1,200)');
  });
});

describe('the chain', () => {
  it('puts the person last and everyone above them in "Reports to", from the top down', () => {
    const chain = { people: [ceo, vp, ada] };
    expect(subjectOf(chain)).toBe(ada);
    expect(reportsToOf(chain)).toEqual([ceo, vp]);
  });

  it('has nobody above someone at the top', () => {
    const chain = { people: [ceo] };
    expect(subjectOf(chain)).toBe(ceo);
    expect(reportsToOf(chain)).toEqual([]);
  });
});

describe('rows', () => {
  it('drills down into a manager and opens anyone else’s profile', () => {
    expect(chartRowAction(ada)).toEqual({ pathname: '/people/org-chart/[id]', params: { id: ada.id } });
    expect(chartRowAction(ben)).toEqual({ pathname: '/people/[id]', params: { id: ben.id } });
  });

  it('says who the person is, what they do and how many report to them', () => {
    expect(chartRowLabel(ada)).toBe('Ada Lovelace, Analyst, Engines, 4 direct reports');
    expect(chartRowLabel(person('Cai Solo', 1))).toBe('Cai Solo, 1 direct report');
    expect(chartRowLabel(ben)).toBe('Ben Okafor, Designer');
  });

  it('says what pressing does', () => {
    expect(chartRowHint(ada)).toBe('Shows their direct reports');
    expect(chartRowHint(ben)).toBe('Opens their profile');
  });
});
