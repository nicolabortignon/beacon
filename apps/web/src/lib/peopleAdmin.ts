import type {
  AdminPeopleFilters,
  AdminPeoplePage,
  AdminPerson,
  OrgRole,
  User,
  UserStatus
} from '@beacon/core';
import {infiniteQueryOptions} from '@tanstack/react-query';
import {api, contractData} from './api';

/** People the admin console asks for at a time. */
export const PEOPLE_PAGE_SIZE = 50;

/** The longest search the server takes. */
const MAX_QUERY = 100;

export const ROLE_LABELS: Record<OrgRole, string> = {
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member'
};

export const STATUS_LABELS: Record<UserStatus, string> = {
  active: 'Active',
  invited: 'Invited',
  deactivated: 'Deactivated'
};

/** What each role may do, in a line, for the role dialog. */
export const ROLE_DESCRIPTIONS: Record<OrgRole, string> = {
  member: 'Posts, comments and chats.',
  admin: 'Also manages people, groups and announcements, and reads the audit log.',
  owner: 'Can do everything, including making and removing other owners.'
};

const STATUSES = Object.keys(STATUS_LABELS) as UserStatus[];
const ROLES = Object.keys(ROLE_LABELS) as OrgRole[];

/**
 * The filters in the address, keeping only what the page offers: a search the server takes, a
 * status and a role. Every key is set, since the router merges this over the raw parameters.
 */
export function peopleFiltersFrom(search: Record<string, unknown>): AdminPeopleFilters {
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  const q = text(search.q);
  const status = text(search.status);
  const role = text(search.role);
  return {
    q: q && q.length <= MAX_QUERY ? q : undefined,
    status: STATUSES.find(known => known === status),
    role: ROLES.find(known => known === role)
  };
}

/** What the console calls someone: their name, or their email address until they have one. */
export function personName(person: Pick<AdminPerson, 'displayName' | 'email'>): string {
  return person.displayName ?? person.email;
}

/** Something the reader may do to a person, from the actions menu. */
export type PersonAction =
  | 'change-role'
  | 'reset-password'
  | 'deactivate'
  | 'reactivate'
  | 'renew-invite'
  | 'revoke-invite';

/**
 * What `reader` may do to `person`, mirroring the server's rules (policy.rs): owners and admins
 * act on members and admins, only owners on owners and on admins’ invites; nobody deactivates
 * themselves; sample people are never changed. Password reset links (`create_password_reset`):
 * owners for anyone active, admins for active members, never for yourself. The server has the
 * last word.
 */
export function personActions(reader: User, person: AdminPerson): PersonAction[] {
  const manages = reader.orgRole === 'owner' || reader.orgRole === 'admin';
  if (!manages || person.isSample) return [];
  const isOwner = reader.orgRole === 'owner';
  switch (person.status) {
    case 'active': {
      if (person.orgRole === 'owner' && !isOwner) return [];
      if (person.id === reader.id) return ['change-role'];
      const resets = isOwner || person.orgRole === 'member';
      return resets
        ? ['change-role', 'reset-password', 'deactivate']
        : ['change-role', 'deactivate'];
    }
    case 'deactivated':
      return person.orgRole === 'owner' && !isOwner ? [] : ['reactivate'];
    case 'invited':
      return person.orgRole === 'admin' && !isOwner ? [] : ['renew-invite', 'revoke-invite'];
  }
}

/** The roles `reader` may give someone, least powerful first. */
export function rolesOffered(reader: User): OrgRole[] {
  return reader.orgRole === 'owner' ? ['member', 'admin', 'owner'] : ['member', 'admin'];
}

/** Whether `person` is the organisation's only active owner, who can't stop being one. */
export function isOnlyOwner(person: AdminPerson, activeOwners: number): boolean {
  return person.status === 'active' && person.orgRole === 'owner' && activeOwners <= 1;
}

/** The admin console's API for people (Enif), for owners and admins. */
export const peopleAdminApi = {
  page: (
    filters: AdminPeopleFilters,
    cursor: string | null,
    signal?: AbortSignal
  ): Promise<AdminPeoplePage> =>
    contractData(
      api.GET('/api/v1/admin/people', {
        params: {
          query: {
            ...filters,
            cursor: cursor ?? undefined,
            limit: PEOPLE_PAGE_SIZE
          }
        },
        signal
      })
    ),
  changeRole: (id: string, orgRole: OrgRole) =>
    contractData(
      api.PUT('/api/v1/admin/people/{id}/role', {
        params: {path: {id}},
        body: {orgRole}
      })
    ),
  deactivate: (id: string) =>
    contractData(
      api.POST('/api/v1/admin/people/{id}/deactivate', {
        params: {path: {id}}
      })
    ),
  reactivate: (id: string) =>
    contractData(
      api.POST('/api/v1/admin/people/{id}/reactivate', {
        params: {path: {id}}
      })
    ),
  renewInvite: (id: string) =>
    contractData(
      api.POST('/api/v1/admin/people/{id}/invite', {
        params: {path: {id}}
      })
    ),
  revokeInvite: (id: string) =>
    contractData(
      api.DELETE('/api/v1/admin/people/{id}/invite', {
        params: {path: {id}}
      })
    ),
  /** A password reset link for them (Hadar), shown once; any earlier one stops working. */
  createResetLink: (id: string) =>
    contractData(
      api.POST('/api/v1/admin/people/{id}/password-reset', {
        params: {path: {id}}
      })
    ),
  /** Stops their pending reset link working (Hadar); nothing happens without one. */
  revokeResetLink: (id: string) =>
    contractData(
      api.DELETE('/api/v1/admin/people/{id}/password-reset', {
        params: {path: {id}}
      })
    )
};

/** Every page of the console's people, whatever the filters. */
export const ADMIN_PEOPLE_KEY = ['admin', 'people'] as const;

/** The console's people for `filters`, by name, a page at a time. */
export function adminPeopleQuery(filters: AdminPeopleFilters) {
  return infiniteQueryOptions({
    queryKey: [...ADMIN_PEOPLE_KEY, filters],
    queryFn: ({pageParam, signal}) => peopleAdminApi.page(filters, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: page => page.nextCursor
  });
}
