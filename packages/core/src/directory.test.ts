import { describe, expect, it } from 'vitest';
import {
  DIRECTORY_FILTER_MAX,
  directoryFilters,
  directoryFiltersText,
  hasDirectoryFilters,
  sameDirectoryFilters,
} from './directory';

describe('directoryFilters', () => {
  it('keeps the filters in use, trimmed', () => {
    expect(directoryFilters({ department: '  Engines ', location: 'London' })).toEqual({
      department: 'Engines',
      location: 'London',
    });
  });

  it('leaves out empty, blank and missing ones, as the server does', () => {
    expect(directoryFilters({ department: '   ', location: null })).toEqual({});
    expect(directoryFilters({ department: undefined, location: '' })).toEqual({});
    expect(directoryFilters({})).toEqual({});
  });

  it('leaves out one the server would refuse: too long, or with control characters', () => {
    expect(directoryFilters({ department: 'x'.repeat(DIRECTORY_FILTER_MAX) })).toEqual({
      department: 'x'.repeat(DIRECTORY_FILTER_MAX),
    });
    expect(directoryFilters({ department: 'x'.repeat(DIRECTORY_FILTER_MAX + 1) })).toEqual({});
    expect(directoryFilters({ location: 'Lon\u0000don' })).toEqual({});
    // Line and paragraph separators break a line, so the server refuses them too.
    expect(directoryFilters({ department: 'R\u2028D' })).toEqual({});
    expect(directoryFilters({ department: 'R\u2029D' })).toEqual({});
    expect(directoryFilters({ location: '\u{1F30D}'.repeat(DIRECTORY_FILTER_MAX) })).toEqual({
      location: '\u{1F30D}'.repeat(DIRECTORY_FILTER_MAX),
    });
  });
});

describe('hasDirectoryFilters', () => {
  it('says whether any filter is in use', () => {
    expect(hasDirectoryFilters({})).toBe(false);
    expect(hasDirectoryFilters({ location: 'London' })).toBe(true);
  });
});

describe('directoryFiltersText', () => {
  it('names the filters in use, department first', () => {
    expect(directoryFiltersText({ department: 'Engines', location: 'London' })).toBe(
      'Engines, London',
    );
    expect(directoryFiltersText({ location: 'London' })).toBe('London');
    expect(directoryFiltersText({ department: 'Engines' })).toBe('Engines');
  });

  it('is null without filters', () => {
    expect(directoryFiltersText({})).toBeNull();
  });
});

describe('sameDirectoryFilters', () => {
  it('treats case and surrounding spaces as the same, as the server and its cursors do', () => {
    expect(sameDirectoryFilters({ department: 'engines ' }, { department: 'Engines' })).toBe(true);
    expect(sameDirectoryFilters({}, { department: '' })).toBe(true);
  });

  it('tells different filters apart', () => {
    expect(sameDirectoryFilters({ department: 'Engines' }, { location: 'Engines' })).toBe(false);
    expect(sameDirectoryFilters({ department: 'Engines' }, {})).toBe(false);
  });
});
