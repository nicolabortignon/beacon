import type {AdminPerson, OrgRole, User, UserStatus} from '@beacon/core';
import {describe, expect, it, vi} from 'vitest';
import {admin, member, owner} from '../test/fixtures';
import {
  isOnlyOwner,
  peopleAdminApi,
  peopleFiltersFrom,
  personActions,
  personName,
  rolesOffered
} from './peopleAdmin';

function listed(user: User, fields: Partial<AdminPerson> = {}): AdminPerson {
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

const someone = {...member, id: '0190a5d2-0000-7000-8000-000000000042'};
const otherOwner = {
  ...owner,
  id: '0190a5d2-0000-7000-8000-000000000043',
  orgRole: 'owner' as const
};

describe('peopleFiltersFrom', () => {
  it('keeps what the page offers and drops the rest', () => {
    expect(peopleFiltersFrom({q: '  ada ', status: 'invited', role: 'admin'})).toEqual({
      q: 'ada',
      status: 'invited',
      role: 'admin'
    });
    expect(peopleFiltersFrom({q: '', status: 'gone', role: 'king', other: 'x'})).toEqual({
      q: undefined,
      status: undefined,
      role: undefined
    });
    expect(peopleFiltersFrom({q: 'a'.repeat(101), status: 7})).toEqual({
      q: undefined,
      status: undefined,
      role: undefined
    });
  });
});

describe('personName', () => {
  it('is the name, or the email address until there is one', () => {
    expect(personName(listed(member))).toBe('Theo Mensah');
    expect(personName(listed(member, {displayName: null}))).toBe('theo@northwind.example');
  });
});

describe('personActions', () => {
  it('offers active people a role change and deactivation, never on your own row', () => {
    expect(personActions(owner, listed(someone))).toEqual([
      'change-role',
      'reset-password',
      'deactivate'
    ]);
    expect(personActions(owner, listed(owner))).toEqual(['change-role']);
    expect(personActions(admin, listed(admin))).toEqual(['change-role']);
  });

  it('leaves owners to owners', () => {
    expect(personActions(admin, listed(otherOwner))).toEqual([]);
    expect(personActions(owner, listed(otherOwner))).toEqual([
      'change-role',
      'reset-password',
      'deactivate'
    ]);
    expect(personActions(admin, listed(otherOwner, {status: 'deactivated'}))).toEqual([]);
    expect(personActions(owner, listed(otherOwner, {status: 'deactivated'}))).toEqual([
      'reactivate'
    ]);
  });

  it('offers deactivated people reactivation, and invited people their invite', () => {
    expect(personActions(admin, listed(someone, {status: 'deactivated'}))).toEqual(['reactivate']);
    expect(personActions(admin, listed(someone, {status: 'invited'}))).toEqual([
      'renew-invite',
      'revoke-invite'
    ]);
  });

  it('leaves admins’ invites to owners, and sample people alone', () => {
    const invitedAdmin = listed(someone, {
      status: 'invited',
      orgRole: 'admin'
    });
    expect(personActions(admin, invitedAdmin)).toEqual([]);
    expect(personActions(owner, invitedAdmin)).toEqual(['renew-invite', 'revoke-invite']);
    expect(personActions(owner, listed(someone, {isSample: true}))).toEqual([]);
  });

  it('offers members nothing', () => {
    expect(personActions(member, listed(someone))).toEqual([]);
  });
});

describe('personActions: password reset links (Hadar)', () => {
  const readers: Record<OrgRole, User> = {owner, admin, member};
  const roles: OrgRole[] = ['owner', 'admin', 'member'];
  const statuses: UserStatus[] = ['active', 'deactivated', 'invited'];

  /** policy.rs `create_password_reset`: owners for anyone, admins for members; active only. */
  function allowed(reader: OrgRole, target: OrgRole, status: UserStatus, isSelf: boolean) {
    if (isSelf || status !== 'active') return false;
    return reader === 'owner' || (reader === 'admin' && target === 'member');
  }

  const cases = roles.flatMap(reader =>
    roles.flatMap(target =>
      statuses.flatMap(status =>
        // You can only be yourself in your own role.
        (reader === target ? [false, true] : [false]).map(isSelf => ({
          reader,
          target,
          status,
          isSelf,
          offered: allowed(reader, target, status, isSelf)
        }))
      )
    )
  );

  it.each(cases)(
    '$reader → $target, $status, self: $isSelf → offered: $offered',
    ({reader, target, status, isSelf, offered}) => {
      const person = listed(isSelf ? readers[reader] : someone, {orgRole: target, status});
      expect(personActions(readers[reader], person).includes('reset-password')).toBe(offered);
    }
  );

  it('is never offered for sample people', () => {
    expect(personActions(owner, listed(someone, {isSample: true}))).not.toContain('reset-password');
  });

  it('comes right after Change role, keeping the other actions in their order', () => {
    expect(personActions(owner, listed(someone))).toEqual([
      'change-role',
      'reset-password',
      'deactivate'
    ]);
    expect(personActions(owner, listed(otherOwner))).toEqual([
      'change-role',
      'reset-password',
      'deactivate'
    ]);
    expect(personActions(admin, listed(someone))).toEqual([
      'change-role',
      'reset-password',
      'deactivate'
    ]);
    expect(personActions(admin, listed(someone, {orgRole: 'admin'}))).toEqual([
      'change-role',
      'deactivate'
    ]);
  });
});

describe('peopleAdminApi.createResetLink', () => {
  it('asks for a reset link for the person, naming the client', async () => {
    const requests: Request[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push(input instanceof Request ? input : new Request(input, init));
        return Response.json(
          {resetUrl: 'https://beacon.example/reset/abc', expiresAt: '2027-01-03T12:00:00Z'},
          {status: 201}
        );
      })
    );

    await expect(peopleAdminApi.createResetLink(someone.id)).resolves.toEqual({
      resetUrl: 'https://beacon.example/reset/abc',
      expiresAt: '2027-01-03T12:00:00Z'
    });
    expect(requests[0]?.method).toBe('POST');
    expect(new URL(requests[0]?.url ?? '').pathname).toBe(
      `/api/v1/admin/people/${someone.id}/password-reset`
    );
    expect(requests[0]?.headers.get('X-Beacon-Client')).toBe('web');
  });
});

describe('rolesOffered', () => {
  it('lets owners choose any role and admins member or admin', () => {
    expect(rolesOffered(owner)).toEqual(['member', 'admin', 'owner']);
    expect(rolesOffered(admin)).toEqual(['member', 'admin']);
  });
});

describe('isOnlyOwner', () => {
  it('is an active owner when the organisation has one', () => {
    expect(isOnlyOwner(listed(owner), 1)).toBe(true);
    expect(isOnlyOwner(listed(owner), 2)).toBe(false);
    expect(isOnlyOwner(listed(admin), 1)).toBe(false);
  });
});
