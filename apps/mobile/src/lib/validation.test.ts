import type { User } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { PROFILE_FIELDS, firstInvalidField, hasErrors, matchFieldErrors, profileChanges, profileDraft, validateProfile, validateSignIn } from './validation';

const user: User = {
  id: 'u1',
  email: 'ada@example.com',
  displayName: 'Ada Lovelace',
  jobTitle: 'Engineer',
  department: null,
  location: 'London',
  pronouns: null,
  bio: null,
  timeZone: 'Europe/London',
  orgRole: 'member',
  status: 'active',
  createdAt: '2026-12-30T10:00:00Z',
  photo: null,
};

describe('validateSignIn', () => {
  it('accepts an email address and any password', () => {
    expect(validateSignIn({ email: ' ada@example.com ', password: 'x' })).toEqual({});
  });

  it('asks for missing details', () => {
    expect(validateSignIn({ email: '  ', password: '' })).toEqual({ email: 'Enter your email address.', password: 'Enter your password.' });
  });

  it('explains an email address without the right shape', () => {
    expect(validateSignIn({ email: 'ada.example.com', password: 'x' }).email).toBe('Enter an email address like name@example.com.');
    expect(validateSignIn({ email: 'ada @example.com', password: 'x' }).email).toBeDefined();
  });
});

describe('validateProfile', () => {
  it('accepts the current profile', () => {
    expect(validateProfile(profileDraft(user))).toEqual({});
  });

  it('requires a name', () => {
    expect(validateProfile({ ...profileDraft(user), displayName: '   ' })).toEqual({ displayName: 'Enter your name.' });
  });

  it('limits lengths in characters, so emoji count once', () => {
    expect(validateProfile({ ...profileDraft(user), displayName: '😀'.repeat(100) })).toEqual({});
    expect(validateProfile({ ...profileDraft(user), jobTitle: 'x'.repeat(101) })).toEqual({ jobTitle: 'Use 100 characters or fewer.' });
    expect(validateProfile({ ...profileDraft(user), bio: 'x'.repeat(2001) })).toEqual({ bio: 'Use 2,000 characters or fewer.' });
  });

  it('checks that a time zone looks like an IANA name', () => {
    for (const zone of ['UTC', 'America/Argentina/Buenos_Aires', 'Etc/GMT+5', 'America/Port-au-Prince', '']) {
      expect(validateProfile({ ...profileDraft(user), timeZone: zone })).toEqual({});
    }
    expect(validateProfile({ ...profileDraft(user), timeZone: 'London time' })).toEqual({ timeZone: 'Use a time zone name like Europe/London.' });
  });
});

describe('profileChanges', () => {
  it('sends nothing when nothing changed, even with stray spaces', () => {
    expect(profileChanges(user, { ...profileDraft(user), displayName: ' Ada Lovelace ' })).toEqual({});
  });

  it('sends only changed fields, trimmed, and clears emptied ones with null', () => {
    const draft = { ...profileDraft(user), jobTitle: '  Principal engineer ', location: '', pronouns: 'she/her', bio: '  Line one\nline two  ' };
    expect(profileChanges(user, draft)).toEqual({ jobTitle: 'Principal engineer', location: null, pronouns: 'she/her', bio: 'Line one\nline two' });
  });
});

describe('matchFieldErrors', () => {
  it('matches camelCase and snake_case fields and keeps the rest for one message', () => {
    const result = matchFieldErrors(
      [
        { field: 'display_name', message: 'Too long.' },
        { field: 'timeZone', message: 'Unknown time zone.' },
        { field: 'avatar', message: 'Not supported.' },
      ],
      ['displayName', 'timeZone'] as const,
    );
    expect(result).toEqual({ byField: { displayName: 'Too long.', timeZone: 'Unknown time zone.' }, other: ['Not supported.'] });
  });
});

describe('hasErrors', () => {
  it('ignores empty entries', () => {
    expect(hasErrors({})).toBe(false);
    expect(hasErrors({ email: undefined })).toBe(false);
    expect(hasErrors({ email: 'Enter your email address.' })).toBe(true);
  });
});

describe('firstInvalidField', () => {
  it('picks the first field with an error in the order the form shows them', () => {
    expect(firstInvalidField({ bio: 'Too long.', jobTitle: 'Too long.' }, PROFILE_FIELDS)).toBe('jobTitle');
    expect(firstInvalidField({ timeZone: undefined, bio: 'Too long.' }, PROFILE_FIELDS)).toBe('bio');
  });

  it('returns null when no field has an error', () => {
    expect(firstInvalidField({}, PROFILE_FIELDS)).toBeNull();
  });
});
