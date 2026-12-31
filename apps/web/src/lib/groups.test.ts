import type {GroupRole} from '@beacon/core';
import {describe, expect, it} from 'vitest';
import {canRemoveMember} from './groups';

const ME = 'me';
const THEM = 'them';

function offer(
  viewerRole: GroupRole | null,
  role: GroupRole,
  {isCompany = false, userId = THEM} = {}
) {
  return canRemoveMember({
    group: {isCompany, viewerRole},
    member: {role, user: {id: userId}},
    viewerId: ME
  });
}

describe('canRemoveMember (the plan’s rules table)', () => {
  it.each([
    ['admin', 'admin', true],
    ['admin', 'moderator', true],
    ['admin', 'member', true],
    ['moderator', 'admin', false],
    ['moderator', 'moderator', false],
    ['moderator', 'member', true],
    ['member', 'member', false],
    [null, 'member', false]
  ] as const)('a group %s removing a %s: %s', (viewerRole, role, expected) => {
    expect(offer(viewerRole, role)).toBe(expected);
  });

  it('never offers it in the company group', () => {
    expect(offer('admin', 'member', {isCompany: true})).toBe(false);
  });

  it('never offers it on yourself: you leave instead', () => {
    expect(offer('admin', 'admin', {userId: ME})).toBe(false);
  });
});
