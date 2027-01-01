import { describe, expect, it } from 'vitest';
import { jobLine, profileFacts, roleLabel } from './profile';

const NOW = Date.parse('2026-12-30T12:00:00Z');

describe('jobLine', () => {
  it('joins the job title and department that are set', () => {
    expect(jobLine({ jobTitle: 'Engineer', department: 'Research' })).toBe('Engineer · Research');
    expect(jobLine({ jobTitle: null, department: 'Research' })).toBe('Research');
    expect(jobLine({ jobTitle: ' ', department: null })).toBeNull();
  });

  it('tolerates fields missing from an older or newer server', () => {
    expect(jobLine({ department: 'Research' } as unknown as { jobTitle: string | null; department: string | null })).toBe('Research');
  });
});

describe('roleLabel', () => {
  it('labels owners and admins only', () => {
    expect(roleLabel('owner')).toBe('Owner');
    expect(roleLabel('admin')).toBe('Admin');
    expect(roleLabel('member')).toBeNull();
  });
});

describe('profileFacts', () => {
  it('lists the email, then the facts that are set, with the local time', () => {
    expect(profileFacts({ email: 'ada@example.com', pronouns: 'she/her', location: null, timeZone: 'Asia/Tokyo' }, NOW)).toEqual([
      { key: 'email', label: 'Email', value: 'ada@example.com' },
      { key: 'pronouns', label: 'Pronouns', value: 'she/her' },
      { key: 'time', label: 'Local time', value: '21:00 · Asia/Tokyo' },
    ]);
  });

  it('shows an unknown time zone by name', () => {
    expect(profileFacts({ email: 'a@example.com', pronouns: null, location: 'London', timeZone: 'Mars/Base' }, NOW)).toEqual([
      { key: 'email', label: 'Email', value: 'a@example.com' },
      { key: 'location', label: 'Location', value: 'London' },
      { key: 'time', label: 'Time zone', value: 'Mars/Base' },
    ]);
  });
});
