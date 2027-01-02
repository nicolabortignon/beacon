import {ApiProblemError} from './http';
import {describe, expect, it} from 'vitest';
import {adminGroup, deletedGroup, hiddenGroup} from '../test/groupsAdminFixtures';
import {groupActions, groupLabel, groupsFiltersFrom, refusal} from './groupsAdmin';

describe('groupsFiltersFrom', () => {
  it('keeps what the page offers and drops the rest', () => {
    expect(
      groupsFiltersFrom({q: '  design ', privacy: 'secret', state: 'archived', needsAdmin: true})
    ).toEqual({q: 'design', privacy: 'secret', state: 'archived', needsAdmin: true});
    expect(groupsFiltersFrom({needsAdmin: 'true'}).needsAdmin).toBe(true);
    expect(
      groupsFiltersFrom({q: '', privacy: 'public', state: 'gone', needsAdmin: false, x: 1})
    ).toEqual({q: undefined, privacy: undefined, state: undefined, needsAdmin: undefined});
    expect(groupsFiltersFrom({q: 'a'.repeat(101), privacy: 7}).q).toBeUndefined();
  });
});

describe('groupLabel', () => {
  it('is the name, or says it is a secret group the reader is not in', () => {
    expect(groupLabel(adminGroup(1, {name: 'Design'}))).toBe('Design');
    expect(groupLabel(hiddenGroup(2))).toBe('Secret group you’re not in');
  });
});

describe('groupActions', () => {
  it('offers what the server allows, archiving or unarchiving by state, deleting last', () => {
    expect(groupActions(adminGroup(1))).toEqual([
      'appoint-admin',
      'change-privacy',
      'archive',
      'delete'
    ]);
    expect(groupActions(adminGroup(1, {archivedAt: '2027-01-01T00:00:00Z'}))).toEqual([
      'appoint-admin',
      'change-privacy',
      'unarchive',
      'delete'
    ]);
    expect(groupActions(hiddenGroup(2))).toEqual(['appoint-admin']);
    expect(
      groupActions(
        adminGroup(3, {
          isCompany: true,
          viewer: {canAppointAdmin: false, canArchive: false, privacyOptions: [], canDelete: false}
        })
      )
    ).toEqual([]);
  });

  it('offers only restoring a deleted group, and nothing when the reader may not', () => {
    expect(groupActions(deletedGroup(4))).toEqual(['restore']);
    expect(groupActions(deletedGroup(5, {viewer: {canRestore: false}}))).toEqual([]);
    // Whatever else the flags say.
    expect(groupActions(deletedGroup(6, {viewer: {canArchive: true, canDelete: true}}))).toEqual([
      'restore'
    ]);
  });
});

describe('refusal', () => {
  const refused = (status: number, problem: Record<string, unknown>) =>
    new ApiProblemError(status, {type: 'about:blank', title: 'x', status, ...problem});

  it('gives the server’s reason for a refusal, or the page’s own words for the code', () => {
    expect(
      refusal(refused(403, {code: 'forbidden', detail: 'Nobody active is left in this group.'}))
    ).toBe('Nobody active is left in this group.');
    expect(
      refusal(
        refused(422, {
          code: 'validation_failed',
          errors: [{field: 'userId', message: 'Choose someone active in this group.'}]
        })
      )
    ).toBe('Choose someone active in this group.');
    expect(
      refusal(
        refused(422, {
          code: 'validation_failed',
          errors: [{field: 'confirmName', message: 'That’s not this group’s name.'}]
        })
      )
    ).toBe('That’s not this group’s name.');
    expect(
      refusal(refused(409, {code: 'privacy_widening'}), {privacy_widening: 'Only more private.'})
    ).toBe('Only more private.');
    expect(refusal(new TypeError('Failed to fetch'))).toBe(
      'Beacon couldn’t be reached. Check your connection and try again.'
    );
  });
});
