import type {User, UserSummary} from '@beacon/core';
import {infiniteQueryOptions, queryOptions} from '@tanstack/react-query';
import {accountsApi} from './accounts';

/** The people directory (`GET /users?q=`), loaded a page at a time. */
export function directoryQuery(q: string) {
  return infiniteQueryOptions({
    queryKey: ['users', 'directory', q],
    queryFn: ({pageParam, signal}) =>
      accountsApi.directory({q: q || undefined, cursor: pageParam}, signal),
    initialPageParam: null as string | null,
    getNextPageParam: page => page.nextCursor
  });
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
