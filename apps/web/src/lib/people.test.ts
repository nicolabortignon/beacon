import type {DirectoryFilters} from '@beacon/core';
import {QueryClient} from '@tanstack/react-query';
import {describe, expect, it} from 'vitest';
import {colleagues} from '../test/fixtures';
import {json, mockApi} from '../test/mockApi';
import {directoryHref} from './links';
import {
  ALL_CHOICE,
  directoryAnnouncement,
  directoryFiltersFrom,
  directoryLabel,
  directoryQuery,
  facetsQuery,
  FACETS_STALE_MS,
  filterChoices,
  spelledFilters
} from './people';

function client() {
  return new QueryClient({defaultOptions: {queries: {retry: false}}});
}

describe('directoryQuery', () => {
  it('asks for the filters only when they’re set', async () => {
    const api = mockApi({
      routes: {'GET /api/v1/users': () => json({items: colleagues(1), nextCursor: null})}
    });
    const queryClient = client();

    await queryClient.fetchInfiniteQuery(directoryQuery(''));
    await queryClient.fetchInfiniteQuery(directoryQuery('ada', {department: 'Engines'}));
    await queryClient.fetchInfiniteQuery(
      directoryQuery('', {department: ' Engines ', location: 'London'})
    );

    const [plain, searched, filtered] = api.calls('GET /api/v1/users').map(call => call.url);
    // Pages of 24, which fill rows of two, three and four cards.
    expect(plain?.search).toBe('?limit=24');
    expect(searched?.searchParams.get('q')).toBe('ada');
    expect(searched?.searchParams.get('department')).toBe('Engines');
    expect(searched?.searchParams.has('location')).toBe(false);
    expect(filtered?.searchParams.get('department')).toBe('Engines');
    expect(filtered?.searchParams.get('location')).toBe('London');
    expect(filtered?.searchParams.has('q')).toBe(false);
  });

  it('keeps each combination of search and filters apart', () => {
    const keys = [
      directoryQuery('').queryKey,
      directoryQuery('ada').queryKey,
      directoryQuery('', {department: 'Engines'}).queryKey,
      directoryQuery('', {location: 'Engines'}).queryKey,
      directoryQuery('', {department: 'Engines', location: 'London'}).queryKey
    ].map(key => JSON.stringify(key));
    expect(new Set(keys).size).toBe(keys.length);
    // Under ['users'], which profile edits refresh.
    expect(directoryQuery('', {department: 'Engines'}).queryKey.slice(0, 2)).toEqual([
      'users',
      'directory'
    ]);
  });
});

describe('facetsQuery', () => {
  it('asks once per combination of filters, and keeps the answer for five minutes', async () => {
    const facets = {departments: [{value: 'Engines', count: 3}], locations: []};
    const api = mockApi({routes: {'GET /api/v1/users/facets': () => json(facets)}});
    const queryClient = client();

    expect(await queryClient.fetchQuery(facetsQuery({}))).toEqual(facets);
    await queryClient.fetchQuery(facetsQuery({department: 'Engines', location: 'London'}));
    await queryClient.fetchQuery(facetsQuery({department: 'Engines', location: 'London'}));

    const calls = api.calls('GET /api/v1/users/facets').map(call => call.url);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.search).toBe('');
    expect(calls[1]?.searchParams.get('department')).toBe('Engines');
    expect(calls[1]?.searchParams.get('location')).toBe('London');
    expect(facetsQuery({department: 'Engines'}).queryKey).toEqual([
      'users',
      'facets',
      'Engines',
      null
    ]);
    expect(facetsQuery({}).staleTime).toBe(FACETS_STALE_MS);
    expect(FACETS_STALE_MS).toBe(5 * 60 * 1000);
  });

  it('keeps, while new filters’ choices load, the list that doesn’t depend on the filter changed', () => {
    const previous = {
      departments: [{value: 'Engines', count: 3}],
      locations: [{value: 'London', count: 2}]
    };
    /** What shows for `next` while it loads, after the answer for `was`. */
    const shown = (next: DirectoryFilters, was: DirectoryFilters) => {
      const placeholder = facetsQuery(next).placeholderData as (
        data: typeof previous | undefined,
        query: {queryKey: readonly unknown[]} | undefined
      ) => unknown;
      return placeholder(previous, {queryKey: facetsQuery(was).queryKey});
    };

    // The departments depend only on the location, so choosing a department keeps them.
    expect(shown({department: 'Engines'}, {})).toEqual({
      departments: previous.departments,
      locations: undefined
    });
    // And the locations only on the department, matched whatever its case.
    expect(shown({department: 'Engines', location: 'London'}, {department: 'engines'})).toEqual({
      departments: undefined,
      locations: previous.locations
    });
    // Both changed, or nothing answered yet: nothing to keep.
    expect(shown({location: 'London'}, {department: 'Engines'})).toBeUndefined();
    const placeholder = facetsQuery({department: 'Engines'}).placeholderData as (
      ...args: unknown[]
    ) => unknown;
    expect(placeholder(undefined, undefined)).toBeUndefined();
  });
});

describe('directoryFiltersFrom', () => {
  it('keeps the filters the address holds, trimmed, and drops what the server would refuse', () => {
    expect(directoryFiltersFrom({department: ' Engines ', location: 'London'})).toEqual({
      department: 'Engines',
      location: 'London'
    });
    // Numbers arrive parsed as JSON.
    expect(directoryFiltersFrom({department: 42})).toEqual({
      department: '42',
      location: undefined
    });
    expect(
      directoryFiltersFrom({department: '', location: 'x'.repeat(101), other: 'Engines'})
    ).toEqual({department: undefined, location: undefined});
    expect(directoryFiltersFrom({department: 'Eng\u0007ines', location: null})).toEqual({
      department: undefined,
      location: undefined
    });
  });
});

describe('directoryLabel and directoryAnnouncement', () => {
  it('say what the list shows', () => {
    expect(directoryLabel('', {})).toBe('People');
    expect(directoryLabel('ada', {})).toBe('People matching “ada”');
    expect(directoryLabel('', {department: 'Engines'})).toBe('People in Engines');
    expect(directoryLabel('ada', {department: 'Engines', location: 'London'})).toBe(
      'People in Engines, London, matching “ada”'
    );
  });

  it('say how many people were found, or that nobody was', () => {
    const {none, some} = directoryAnnouncement('', {department: 'Engines', location: 'London'});
    expect(none).toBe('No one matches these filters.');
    expect(some(12)).toBe('12 people in Engines, London');
    expect(some(1)).toBe('1 person in Engines, London');
    expect(directoryAnnouncement('ada', {}).none).toBe('No one matches “ada”.');
    // With filters too, the search may be what empties the list.
    expect(directoryAnnouncement('zzz', {department: 'Engines'}).none).toBe(
      'No one in Engines matches “zzz”.'
    );
    expect(directoryAnnouncement('ada', {location: 'London'}).some(2)).toBe(
      '2 people in London, matching “ada”'
    );
    expect(directoryAnnouncement('', {}).none).toBe('No one’s here yet.');
  });
});

describe('filterChoices', () => {
  const facets = [
    {value: 'Engines', count: 42},
    {value: 'Finance', count: 1}
  ];

  it('offers everyone first, then each value with how many people have it', () => {
    const {choices, selectedKey} = filterChoices(facets, undefined);
    expect(selectedKey).toBe(ALL_CHOICE);
    expect(choices.map(choice => [choice.value, choice.description])).toEqual([
      ['Engines', '42 people'],
      ['Finance', '1 person']
    ]);
    expect(new Set([ALL_CHOICE, ...choices.map(choice => choice.key)]).size).toBe(3);
  });

  it('chooses the value in use, whatever its case', () => {
    const {choices, selectedKey} = filterChoices(facets, 'engines');
    expect(choices).toHaveLength(2);
    expect(choices.find(choice => choice.key === selectedKey)?.value).toBe('Engines');
  });

  it('still offers the value in use while the values load, or once nobody has it', () => {
    for (const listed of [undefined, facets]) {
      const {choices, selectedKey} = filterChoices(listed, 'Sales');
      const chosen = choices.find(choice => choice.key === selectedKey);
      expect(chosen).toEqual({key: selectedKey, value: 'Sales', description: null});
      expect(choices[0]).toBe(chosen);
    }
  });

  it('never takes a value for “All”', () => {
    const {choices} = filterChoices([{value: ALL_CHOICE, count: 2}], undefined);
    expect(choices[0]?.key).not.toBe(ALL_CHOICE);
  });
});

describe('spelledFilters', () => {
  const facets = {
    departments: [{value: 'Engines', count: 42}],
    locations: [{value: 'London', count: 12}]
  };

  it('spells each filter in use as the choices do, whatever its case', () => {
    expect(spelledFilters({department: 'engines', location: 'LONDON'}, facets)).toEqual({
      department: 'Engines',
      location: 'London'
    });
  });

  it('keeps the spelling of a value the choices don’t list, or before they arrive', () => {
    expect(spelledFilters({department: 'engines', location: 'Atlantis'}, undefined)).toEqual({
      department: 'engines',
      location: 'Atlantis'
    });
    const departmentsOnly = {departments: facets.departments, locations: undefined};
    expect(spelledFilters({location: 'Atlantis'}, departmentsOnly)).toEqual({
      department: undefined,
      location: 'Atlantis'
    });
  });
});

describe('directoryHref', () => {
  it('opens the directory filtered', () => {
    expect(directoryHref({department: 'Engines'})).toBe('/people?department=Engines');
    expect(directoryHref({location: 'São Paulo & Co'})).toBe(
      '/people?location=S%C3%A3o+Paulo+%26+Co'
    );
    expect(directoryHref({department: 'Engines', location: 'London'})).toBe(
      '/people?department=Engines&location=London'
    );
    expect(directoryHref({})).toBe('/people');
  });

  it('keeps values that look like JSON as text', () => {
    expect(directoryHref({department: '123'})).toBe('/people?department=%22123%22');
  });
});
