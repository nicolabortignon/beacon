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
export function userSummaryOf({id, displayName, jobTitle, department}: User): UserSummary {
  return {id, displayName, jobTitle, department};
}
