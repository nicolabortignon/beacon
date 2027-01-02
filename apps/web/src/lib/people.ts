import {
  type DirectoryFacet,
  type DirectoryFilters,
  directoryFilters,
  directoryFiltersText,
  type User,
  type UserSummary
} from '@beacon/core';
import {infiniteQueryOptions, queryOptions} from '@tanstack/react-query';
import {accountsApi} from './accounts';
import {plural} from './format';

/**
 * The people directory (`GET /users?q=&department=&location=`), loaded a page at a time. Each
 * search and set of filters is its own list: a page's cursor only continues the list it came from.
 */
export function directoryQuery(q: string, filters: DirectoryFilters = {}) {
  const {department, location} = directoryFilters(filters);
  return infiniteQueryOptions({
    queryKey: ['users', 'directory', q, department ?? null, location ?? null],
    queryFn: ({pageParam, signal}) =>
      accountsApi.directory({q: q || undefined, department, location, cursor: pageParam}, signal),
    initialPageParam: null as string | null,
    getNextPageParam: page => page.nextCursor
  });
}

/** How long the directory's filter choices are kept before they're asked for again. */
export const FACETS_STALE_MS = 5 * 60 * 1000;

/** The filter choices on show: a list is undefined until it's known for the filters in use. */
export interface ShownFacets {
  departments: DirectoryFacet[] | undefined;
  locations: DirectoryFacet[] | undefined;
}

/**
 * The directory's filter choices (`GET /users/facets`): the departments of people in the location
 * chosen, and the locations of people in the department chosen, each with how many people have
 * it. Asked for once per combination of filters, and kept for five minutes.
 *
 * While new filters' choices load, the list that doesn't depend on the filter changed stays from
 * the last answer: choosing a department keeps the departments, and choosing a location the
 * locations. The other list is undefined until the answer comes.
 */
export function facetsQuery(filters: DirectoryFilters) {
  const {department, location} = directoryFilters(filters);
  // The server matches the filters whatever their case.
  const same = (a: unknown, b: string | undefined) =>
    (typeof a === 'string' ? a.toLowerCase() : null) === (b?.toLowerCase() ?? null);
  return queryOptions({
    queryKey: ['users', 'facets', department ?? null, location ?? null],
    queryFn: ({signal}): Promise<ShownFacets> =>
      accountsApi.directoryFacets({department, location}, signal),
    staleTime: FACETS_STALE_MS,
    placeholderData: (previous, previousQuery): ShownFacets | undefined => {
      if (previous === undefined || previousQuery === undefined) return undefined;
      const [, , wasDepartment, wasLocation] = previousQuery.queryKey;
      const departments = same(wasLocation, location) ? previous.departments : undefined;
      const locations = same(wasDepartment, department) ? previous.locations : undefined;
      return departments || locations ? {departments, locations} : undefined;
    }
  });
}

/**
 * The directory's filters from its address (`/people?department=&location=`): trimmed, with
 * what the server would refuse dropped rather than turned into an error. Both keys are always
 * set, as the router merges what `validateSearch` returns over the raw parameters. (Numbers
 * arrive parsed as JSON.)
 */
export function directoryFiltersFrom(search: Record<string, unknown>): {
  department: string | undefined;
  location: string | undefined;
} {
  const text = (value: unknown) =>
    typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
      ? String(value)
      : undefined;
  const {department, location} = directoryFilters({
    department: text(search.department),
    location: text(search.location)
  });
  return {department, location};
}

/**
 * The filters in use as the choices spell them ("Engines" for "engines" typed into the address),
 * for the tags, the list's name and what's said about it, so they match the pickers. A value the
 * choices don't list keeps its own spelling.
 */
export function spelledFilters(
  filters: DirectoryFilters,
  facets: ShownFacets | undefined
): DirectoryFilters {
  const spell = (value: string | undefined, listed: DirectoryFacet[] | undefined) =>
    value === undefined
      ? undefined
      : (listed?.find(facet => facet.value.toLowerCase() === value.toLowerCase())?.value ?? value);
  return {
    department: spell(filters.department, facets?.departments),
    location: spell(filters.location, facets?.locations)
  };
}

/** What the list holds after "People": " in Engines, London, matching “ada”", or nothing. */
function directoryScope(q: string, filters: DirectoryFilters): string {
  const where = directoryFiltersText(filters);
  return `${where ? ` in ${where}` : ''}${q ? `${where ? ',' : ''} matching “${q}”` : ''}`;
}

/** The directory list's name: "People in Engines, London, matching “ada”". */
export function directoryLabel(q: string, filters: DirectoryFilters): string {
  return `People${directoryScope(q, filters)}`;
}

/**
 * Why the directory lists nobody, for its empty state's heading: "No one in Engines matches
 * “zzz”" when there's a search (which may be what empties the list), "No one matches these
 * filters" without one.
 */
export function directoryNobody(q: string, filters: DirectoryFilters): string {
  const where = directoryFiltersText(filters);
  if (where === null) return q ? `No one matches “${q}”` : 'No one’s here yet';
  return q ? `No one in ${where} matches “${q}”` : 'No one matches these filters';
}

/**
 * What screen readers hear when a search or a filter changes the directory
 * (`useAnnounceResults`): "12 people in Engines, London", or why nobody is listed.
 */
export function directoryAnnouncement(
  q: string,
  filters: DirectoryFilters
): {none: string; some: (count: number) => string} {
  const scope = directoryScope(q, filters);
  return {
    none: `${directoryNobody(q, filters)}.`,
    some: count => `${plural(count, 'person', 'people')}${scope}`
  };
}

/** The key of a filter picker's first choice, everyone ("All departments"). */
export const ALL_CHOICE = 'all';

/** A value a filter picker offers: its key, the value, and how many people have it. */
export interface FilterChoice {
  key: string;
  value: string;
  /** "42 people"; none for the value in use when the choices don't list it. */
  description: string | null;
}

/**
 * A filter picker's values (after "All …", whose key is `ALL_CHOICE`) and which is chosen. The
 * value in use is matched whatever its case, as the server matches it. While the values load, or
 * once nobody has the value in use, it's offered first, so the picker still shows it.
 */
export function filterChoices(
  facets: DirectoryFacet[] | undefined,
  value: string | undefined
): {choices: FilterChoice[]; selectedKey: string} {
  // Prefixed, so no value is taken for "All".
  const keyOf = (text: string) => `value:${text}`;
  const choices: FilterChoice[] = (facets ?? []).map(facet => ({
    key: keyOf(facet.value),
    value: facet.value,
    description: plural(facet.count, 'person', 'people')
  }));
  if (value === undefined) return {choices, selectedKey: ALL_CHOICE};
  const chosen = choices.find(choice => choice.value.toLowerCase() === value.toLowerCase());
  if (chosen) return {choices, selectedKey: chosen.key};
  const inUse = {key: keyOf(value), value, description: null};
  return {choices: [inUse, ...choices], selectedKey: inUse.key};
}

/**
 * The first ten people in the directory matching `q` (`GET /users?q=&limit=10`), for a people
 * picker (`ui/PeoplePicker.tsx`'s `search`).
 */
export function directorySearch(q: string) {
  return {
    queryKey: ['users', 'directory', 'pick', q] as const,
    queryFn: async ({signal}: {signal: AbortSignal}) =>
      (await accountsApi.directory({q, limit: 10}, signal)).items
  };
}

/** A person's profile (`GET /users/{id}`), with their manager and reports. */
export function profileQuery(id: string) {
  return queryOptions({
    queryKey: ['users', 'profile', id],
    queryFn: ({signal}) => accountsApi.profile(id, signal)
  });
}

/** "Software Engineer · Engineering" */
export function roleLine({jobTitle, department}: Pick<UserSummary, 'jobTitle' | 'department'>) {
  return [jobTitle, department].filter(Boolean).join(' · ');
}

/** The short form of a person that posts and lists carry. */
export function userSummaryOf({id, displayName, jobTitle, department, photo}: User): UserSummary {
  return {id, displayName, jobTitle, department, photo};
}
