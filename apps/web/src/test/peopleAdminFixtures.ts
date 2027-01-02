import type {
  AdminPerson,
  ChangeOrgRoleRequest,
  CreateInviteRequest,
  Invite,
  User
} from '@beacon/core';
import {owner, summaryOf} from './fixtures';
import {json, type MockRoutes, noContent, problem} from './mockApi';

/** `user` as the admin console lists them: active, with nothing else to say. */
export function listed(user: User, fields: Partial<AdminPerson> = {}): AdminPerson {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    jobTitle: user.jobTitle,
    department: user.department,
    photo: user.photo,
    orgRole: user.orgRole,
    status: 'active',
    createdAt: user.createdAt,
    deactivatedAt: null,
    lastActiveAt: null,
    isSample: false,
    invite: null,
    passwordResetExpiresAt: null,
    ...fields
  };
}

/** Someone invited, who hasn't joined: `number` tells them apart. */
export function invitedPerson(
  number: number,
  fields: Partial<AdminPerson> = {},
  usable = true
): AdminPerson {
  const id = `0190a5d2-0000-7000-b000-${String(number).padStart(12, '0')}`;
  return {
    id,
    email: `new${number}@northwind.example`,
    displayName: null,
    jobTitle: null,
    department: null,
    photo: null,
    orgRole: 'member',
    status: 'invited',
    createdAt: '2026-12-30T12:00:00Z',
    deactivatedAt: null,
    lastActiveAt: null,
    isSample: false,
    invite: {
      id: `0190a5d2-0000-7000-a000-${String(number).padStart(12, '0')}`,
      invitedBy: summaryOf(owner),
      createdAt: '2026-12-30T12:00:00Z',
      expiresAt: '2027-01-06T12:00:00Z',
      usable
    },
    passwordResetExpiresAt: null,
    ...fields
  };
}

export const INVITE_URL = 'https://beacon.northwind.example/invite/9f8e7d6c';

/** The password reset link a mock server makes (Hadar), and when it stops working. */
export const RESET_URL = 'https://beacon.northwind.example/reset/4b3a2918';
export const RESET_EXPIRES_AT = '2027-01-03T12:00:00Z';

/** The invite a mock server makes for `person`. */
function inviteFor(person: Pick<AdminPerson, 'email' | 'orgRole'>, by: User): Invite {
  return {
    id: '0190a5d2-0000-7000-a000-000000000099',
    email: person.email,
    orgRole: person.orgRole === 'admin' ? 'admin' : 'member',
    invitedBy: summaryOf(by),
    createdAt: '2026-12-30T12:00:00Z',
    expiresAt: '2027-01-06T12:00:00Z'
  };
}

/**
 * A server holding `people`, as `GET /admin/people` lists them (filtered by `status`, `role` and
 * `q`, by name, `limit` at a time), and changing them as the console's endpoints would. `by` is
 * who's signed in, for the invites they make.
 */
export function peopleRoutes(
  start: AdminPerson[],
  by: User
): {routes: MockRoutes; people: () => AdminPerson[]} {
  let people = [...start];
  const name = (person: AdminPerson) => (person.displayName ?? person.email).toLowerCase();
  const update = (id: string, change: Partial<AdminPerson>) => {
    people = people.map(person => (person.id === id ? {...person, ...change} : person));
    return people.find(person => person.id === id);
  };
  const routes: MockRoutes = {
    'GET /api/v1/admin/people': ({url}) => {
      const status = url.searchParams.get('status');
      const role = url.searchParams.get('role');
      const q = url.searchParams.get('q')?.toLowerCase();
      const limit = Number(url.searchParams.get('limit') ?? 50);
      const from = Number(url.searchParams.get('cursor') ?? 0);
      const matching = people
        .filter(person => !status || person.status === status)
        .filter(person => !role || person.orgRole === role)
        .filter(
          person =>
            !q ||
            [person.displayName, person.email, person.jobTitle, person.department].some(field =>
              field?.toLowerCase().includes(q)
            )
        )
        .sort((a, b) => name(a).localeCompare(name(b)));
      const items = matching.slice(from, from + limit);
      return json({
        items,
        nextCursor: from + limit < matching.length ? String(from + limit) : null,
        activeOwners: people.filter(
          person => person.orgRole === 'owner' && person.status === 'active' && !person.isSample
        ).length
      });
    },
    'PUT /api/v1/admin/people/:id/role': ({params, body}) =>
      json(update(params.id!, {orgRole: (body as ChangeOrgRoleRequest).orgRole})),
    'POST /api/v1/admin/people/:id/deactivate': ({params}) =>
      json(
        update(params.id!, {
          status: 'deactivated',
          deactivatedAt: '2027-01-01T12:00:00Z'
        })
      ),
    'POST /api/v1/admin/people/:id/reactivate': ({params}) =>
      json(update(params.id!, {status: 'active', deactivatedAt: null})),
    'POST /api/v1/admin/people/:id/invite': ({params}) => {
      const person = people.find(candidate => candidate.id === params.id);
      if (!person) return problem(404, 'not_found');
      return json({invite: inviteFor(person, by), inviteUrl: INVITE_URL}, {status: 201});
    },
    'POST /api/v1/admin/people/:id/password-reset': ({params}) =>
      update(params.id!, {passwordResetExpiresAt: RESET_EXPIRES_AT})
        ? json({resetUrl: RESET_URL, expiresAt: RESET_EXPIRES_AT}, {status: 201})
        : problem(404, 'not_found'),
    'DELETE /api/v1/admin/people/:id/password-reset': ({params}) =>
      update(params.id!, {passwordResetExpiresAt: null}) ? noContent() : problem(404, 'not_found'),
    'DELETE /api/v1/admin/people/:id/invite': ({params}) => {
      people = people.filter(person => person.id !== params.id);
      return noContent();
    },
    'POST /api/v1/invites': ({body}) => {
      const request = body as CreateInviteRequest;
      const person = invitedPerson(people.length + 50, {
        email: request.email,
        displayName: request.displayName ?? null,
        orgRole: request.orgRole ?? 'member'
      });
      people = [...people, person];
      return json({invite: inviteFor(person, by), inviteUrl: INVITE_URL}, {status: 201});
    }
  };
  return {routes, people: () => people};
}
