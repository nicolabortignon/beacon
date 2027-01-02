import { describe, expect, it } from 'vitest';
import { ANNOUNCEMENT_LIMITS, acknowledgementWords, announcementTitleError } from './announcements';

describe('announcementTitleError', () => {
  it('accepts one line of 1 to 120 characters, counted after trimming', () => {
    expect(announcementTitleError('Office move')).toBeNull();
    expect(announcementTitleError(`  ${'a'.repeat(ANNOUNCEMENT_LIMITS.titleMaxLength)}  `)).toBeNull();
    // Characters, not UTF-16 units: each emoji here is one character, as the server counts.
    expect(announcementTitleError('🎉'.repeat(120))).toBeNull();
  });

  it('asks for a title when there is nothing to show', () => {
    expect(announcementTitleError('')).toBe('Enter a title.');
    expect(announcementTitleError('   ')).toBe('Enter a title.');
    // Joiners alone draw nothing.
    expect(announcementTitleError('\u200d\u200c')).toBe('Enter a title.');
  });

  it('refuses titles over 120 characters', () => {
    expect(announcementTitleError('a'.repeat(121))).toBe('Use 120 characters or fewer.');
  });

  it('refuses control and invisible formatting characters, as the server does', () => {
    expect(announcementTitleError('Office\nmove')).toBe('Remove line breaks and other control characters.');
    expect(announcementTitleError('Office\u200bmove')).toBe('Remove invisible formatting characters.');
    expect(announcementTitleError('\u202eevom eciffO')).toBe('Remove invisible formatting characters.');
    expect(announcementTitleError('\ufeffOffice move')).toBe('Remove invisible formatting characters.');
    expect(announcementTitleError('\u0645\u061c1')).toBe('Remove invisible formatting characters.');
  });

  it('trims a trailing line break before looking for control characters, as the server does', () => {
    expect(announcementTitleError('Office move\n')).toBeNull();
  });
});

describe('acknowledgementWords', () => {
  it('words acknowledging, or dismissing when it doesn’t ask to be acknowledged', () => {
    expect(acknowledgementWords({ requiresAcknowledgement: true })).toEqual({ done: 'Acknowledged', verb: 'acknowledged' });
    expect(acknowledgementWords({ requiresAcknowledgement: false })).toEqual({ done: 'Dismissed', verb: 'dismissed' });
  });
});
