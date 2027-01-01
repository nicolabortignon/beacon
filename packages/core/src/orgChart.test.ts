import { describe, expect, it } from 'vitest';
import { managersFromChain, moreManagersLabel, reportingLineRows } from './orgChart';

const people = (...names: string[]) => names.map((id) => ({ id }));

describe('managersFromChain', () => {
  it('is the chain without the person, top first', () => {
    expect(managersFromChain(people('ceo', 'vp', 'ada'), 'ada')).toEqual(people('ceo', 'vp'));
  });

  it('is empty for someone at the top', () => {
    expect(managersFromChain(people('ada'), 'ada')).toEqual([]);
  });

  it('is null when the chain does not end with the person', () => {
    expect(managersFromChain(people('ceo', 'vp'), 'ada')).toBeNull();
    expect(managersFromChain([], 'ada')).toBeNull();
  });
});

describe('reportingLineRows', () => {
  const row = (id: string) => ({ kind: 'person', person: { id } });

  it('shows up to four managers in full', () => {
    expect(reportingLineRows(people('a'), false)).toEqual([row('a')]);
    expect(reportingLineRows(people('a', 'b', 'c', 'd'), false)).toEqual(['a', 'b', 'c', 'd'].map(row));
    expect(reportingLineRows([], false)).toEqual([]);
  });

  it('collapses a longer line to the top, the hidden count and the nearest two', () => {
    expect(reportingLineRows(people('a', 'b', 'c', 'd', 'e'), false)).toEqual([
      row('a'),
      { kind: 'more', count: 2 },
      row('d'),
      row('e'),
    ]);
    expect(reportingLineRows(people('a', 'b', 'c', 'd', 'e', 'f', 'g'), false)).toEqual([
      row('a'),
      { kind: 'more', count: 4 },
      row('f'),
      row('g'),
    ]);
  });

  it('shows everyone once expanded', () => {
    expect(reportingLineRows(people('a', 'b', 'c', 'd', 'e'), true)).toEqual(
      ['a', 'b', 'c', 'd', 'e'].map(row),
    );
  });
});

describe('moreManagersLabel', () => {
  it('counts the hidden managers', () => {
    expect(moreManagersLabel(1)).toBe('Show 1 more manager');
    expect(moreManagersLabel(3)).toBe('Show 3 more managers');
  });
});
