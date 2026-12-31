import type { Group } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { NEW_GROUP_DRAFT, createGroupRequest, groupChanges, groupDraft, validateGroup, widensPrivacy } from './groupForm';

const group: Group = {
  id: 'g-1',
  name: 'Design',
  privacy: 'closed',
  posting: 'members',
  isCompany: false,
  archivedAt: null,
  memberCount: 3,
  lastPostAt: null,
  viewerRole: 'admin',
  description: 'Pixels',
  createdAt: '',
  viewer: {
    pendingRequest: false,
    canPost: true,
    canEdit: true,
    canArchive: true,
    canManageMembers: true,
    canChangeRoles: true,
    canJoin: false,
    canRequest: false,
    canLeave: true,
  },
};

describe('validateGroup', () => {
  it('needs a name of up to 80 characters, counting emoji as one', () => {
    expect(validateGroup({ ...NEW_GROUP_DRAFT, name: '   ' })).toEqual({ name: 'Enter a name for the group.' });
    expect(validateGroup({ ...NEW_GROUP_DRAFT, name: '🎨'.repeat(80) })).toEqual({});
    expect(validateGroup({ ...NEW_GROUP_DRAFT, name: 'a'.repeat(81) })).toEqual({ name: 'Use 80 characters or fewer.' });
  });

  it('allows a description of up to 1,000 characters', () => {
    expect(validateGroup({ ...NEW_GROUP_DRAFT, name: 'Ops', description: 'a'.repeat(1000) })).toEqual({});
    expect(validateGroup({ ...NEW_GROUP_DRAFT, name: 'Ops', description: 'a'.repeat(1001) })).toEqual({ description: 'Use 1,000 characters or fewer.' });
  });
});

describe('createGroupRequest', () => {
  it('trims the text and leaves out an empty description', () => {
    expect(createGroupRequest({ name: ' Ops ', description: '  ', privacy: 'secret', posting: 'admins' })).toEqual({
      name: 'Ops',
      privacy: 'secret',
      posting: 'admins',
    });
    expect(createGroupRequest({ ...NEW_GROUP_DRAFT, name: 'Ops', description: ' On call ' })).toMatchObject({ description: 'On call' });
  });
});

describe('groupChanges', () => {
  it('sends only what changed', () => {
    expect(groupChanges(group, groupDraft(group))).toEqual({});
    expect(groupChanges(group, { ...groupDraft(group), name: ' UX ', posting: 'admins' })).toEqual({ name: 'UX', posting: 'admins' });
    expect(groupChanges(group, { ...groupDraft(group), description: '' })).toEqual({ description: '' });
  });
});

describe('widensPrivacy', () => {
  it('knows which changes make a group less private', () => {
    expect(widensPrivacy('secret', 'closed')).toBe(true);
    expect(widensPrivacy('closed', 'open')).toBe(true);
    expect(widensPrivacy('open', 'secret')).toBe(false);
    expect(widensPrivacy('closed', 'closed')).toBe(false);
  });
});
