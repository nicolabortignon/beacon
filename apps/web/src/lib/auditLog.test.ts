import {AUDIT_ACTIONS} from '@beacon/core';
import {describe, expect, it} from 'vitest';
import {
  ACTION_KINDS,
  ACTION_LABELS,
  actionLabel,
  auditFiltersFrom,
  auditQueryParams,
  detailsText,
  entryLabel,
  entryPrivacy
} from './auditLog';

describe('entryPrivacy', () => {
  it('says which kind of group an owner or admin joined', () => {
    const joined = (privacy: unknown) => ({
      action: 'group.joined_as_org_admin' as const,
      details: {orgRole: 'admin', role: 'member', requestId: null, privacy}
    });
    expect(entryPrivacy(joined('secret'))).toBe('Secret group');
    expect(entryPrivacy(joined('closed'))).toBe('Closed group');
    // Joins recorded before the server kept the privacy, or with one this app doesn't know.
    expect(entryPrivacy({action: 'group.joined_as_org_admin', details: {role: 'member'}})).toBeNull();
    expect(entryPrivacy(joined('hidden'))).toBeNull();
    expect(entryPrivacy({action: 'group.created', details: {privacy: 'secret'}})).toBeNull();
  });
});

describe('action labels', () => {
  it('say what happened, in words, for every action the server audits', () => {
    const labels = AUDIT_ACTIONS.map(action => ACTION_LABELS[action]);

    for (const [index, label] of labels.entries()) {
      expect(label, AUDIT_ACTIONS[index]).toMatch(/^[A-Z][a-z]/);
      expect(label, AUDIT_ACTIONS[index]).not.toContain('_');
    }
    expect(new Set(labels).size).toBe(AUDIT_ACTIONS.length);
    expect(Object.keys(ACTION_LABELS).sort()).toEqual([...AUDIT_ACTIONS].sort());
    expect(actionLabel('post.removed')).toBe('Removed a post');
    expect(actionLabel('group.joined_as_org_admin')).toBe(
      'Joined a group as an organisation admin'
    );
  });

  it('say when Beacon added someone to a required group as they became active', () => {
    expect(entryLabel({action: 'group.member_added', details: {userId: 'u', role: 'member'}})).toBe(
      'Added someone to a group'
    );
    expect(
      entryLabel({
        action: 'group.member_added',
        details: {userId: 'u', role: 'member', via: 'requirement'}
      })
    ).toBe('Added to a required group');
    expect(entryLabel({action: 'group.required_set', details: {scope: 'everyone'}})).toBe(
      'Made a group required'
    );
  });

  it('show an action this app doesn’t know yet as it is', () => {
    expect(actionLabel('chat.message_removed')).toBe('chat.message_removed');
    expect(actionLabel('toString')).toBe('toString');
  });

  it('come in kinds that cover every action between them', () => {
    const prefixes = ACTION_KINDS.flatMap(kind => kind.id.split(','));
    for (const action of AUDIT_ACTIONS) {
      expect(
        prefixes.filter(prefix => action.startsWith(prefix)),
        action
      ).toHaveLength(1);
    }
  });
});

describe('filters in the address', () => {
  it('keep what the page offers', () => {
    expect(
      auditFiltersFrom({
        action: 'post.,poll.',
        actor: '0190A5D2-0000-7000-8000-000000000002',
        from: '2027-01-01',
        to: '2027-01-31'
      })
    ).toEqual({
      action: 'post.,poll.',
      actor: '0190a5d2-0000-7000-8000-000000000002',
      from: '2027-01-01',
      to: '2027-01-31'
    });
    expect(auditFiltersFrom({action: 'post.removed', actor: 'system'})).toEqual({
      action: 'post.removed',
      actor: 'system',
      from: undefined,
      to: undefined
    });
  });

  it('drop anything else, and half a date range', () => {
    const dropped = {action: undefined, actor: undefined, from: undefined, to: undefined};
    expect(auditFiltersFrom({action: 'post.', actor: 'ada', from: '2027-01-01'})).toEqual(dropped);
    expect(auditFiltersFrom({action: 'nope', from: '2027-02-01', to: '2027-01-01'})).toEqual(
      dropped
    );
    expect(auditFiltersFrom({from: '2027-02-30', to: '2027-03-01', actor: 42})).toEqual(dropped);
  });
});

describe('the server query', () => {
  it('runs from the start of the first day to the end of the last, where the reader is', () => {
    expect(
      auditQueryParams(
        {action: 'group.', actor: 'system', from: '2027-01-01', to: '2027-01-31'},
        'Europe/London'
      )
    ).toEqual({
      action: 'group.',
      actor: 'system',
      from: '2027-01-01T00:00:00.000Z',
      to: '2027-02-01T00:00:00.000Z'
    });
    expect(auditQueryParams({from: '2027-07-01', to: '2027-07-01'}, 'Europe/London')).toEqual({
      action: undefined,
      actor: undefined,
      from: '2027-06-30T23:00:00.000Z',
      to: '2027-07-01T23:00:00.000Z'
    });
  });
});

describe('details', () => {
  it('are pretty-printed JSON text', () => {
    expect(detailsText({details: {fields: ['bio'], note: '<b>hi</b>'}})).toBe(
      '{\n  "fields": [\n    "bio"\n  ],\n  "note": "<b>hi</b>"\n}'
    );
  });
});
