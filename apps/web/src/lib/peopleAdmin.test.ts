import type {AdminPerson, User} from '@beacon/core';
import {describe, expect, it} from 'vitest';
import {admin, member, owner} from '../test/fixtures';
import {
  isOnlyOwner,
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
    expect(personActions(owner, listed(someone))).toEqual(['change-role', 'deactivate']);
    expect(personActions(owner, listed(owner))).toEqual(['change-role']);
    expect(personActions(admin, listed(admin))).toEqual(['change-role']);
  });

  it('leaves owners to owners', () => {
    expect(personActions(admin, listed(otherOwner))).toEqual([]);
    expect(personActions(owner, listed(otherOwner))).toEqual(['change-role', 'deactivate']);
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
