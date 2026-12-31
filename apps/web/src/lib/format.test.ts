import {describe, expect, it} from 'vitest';
import {
  formatLastActive,
  formatLocalTime,
  formatRelativeTime,
  formatWait,
  plural
} from './format';

describe('formatWait', () => {
  it('rounds up to whole seconds, minutes or hours', () => {
    expect(formatWait(1)).toBe('in 1 second');
    expect(formatWait(45)).toBe('in 45 seconds');
    expect(formatWait(61)).toBe('in 2 minutes');
    expect(formatWait(3600)).toBe('in 1 hour');
  });

  it('assumes a minute when the server gave no time', () => {
    expect(formatWait(undefined)).toBe('in 1 minute');
  });
});

describe('formatLastActive', () => {
  const now = Date.parse('2026-12-30T12:00:00Z');

  it('describes recent activity in words', () => {
    expect(formatLastActive('2026-12-30T11:59:00Z', now)).toBe('Active now');
    expect(formatLastActive('2026-12-30T11:45:00Z', now)).toBe('Active 15 minutes ago');
    expect(formatLastActive('2026-12-30T09:00:00Z', now)).toBe('Active 3 hours ago');
    expect(formatLastActive('2026-12-29T10:00:00Z', now)).toBe('Active yesterday');
    expect(formatLastActive('2026-12-26T10:00:00Z', now)).toBe('Active 4 days ago');
  });

  it('gives the date after a week', () => {
    expect(formatLastActive('2026-12-01T10:00:00Z', now)).toBe('Active on 1 Dec 2026');
  });
});

describe('formatRelativeTime', () => {
  const now = Date.parse('2026-12-31T12:00:00Z');

  it('says how long ago, in words, for the past week', () => {
    expect(formatRelativeTime('2026-12-31T11:59:30Z', now)).toBe('just now');
    expect(formatRelativeTime('2026-12-31T11:59:00Z', now)).toBe('1 minute ago');
    expect(formatRelativeTime('2026-12-31T11:15:00Z', now)).toBe('45 minutes ago');
    expect(formatRelativeTime('2026-12-31T09:00:00Z', now)).toBe('3 hours ago');
    expect(formatRelativeTime('2026-12-30T10:00:00Z', now)).toBe('yesterday');
    expect(formatRelativeTime('2026-12-27T10:00:00Z', now)).toBe('4 days ago');
  });

  it('gives the date after a week', () => {
    expect(formatRelativeTime('2026-12-01T10:00:00Z', now)).toBe('1 Dec 2026');
  });

  it('treats a time in the future as just now', () => {
    expect(formatRelativeTime('2026-12-31T12:05:00Z', now)).toBe('just now');
  });
});

describe('formatLocalTime', () => {
  it('gives the time of day in a zone, or null for an unknown zone', () => {
    const now = Date.parse('2026-12-30T12:05:00Z');
    expect(formatLocalTime('Europe/London', now)).toBe('12:05');
    expect(formatLocalTime('Asia/Tokyo', now)).toBe('21:05');
    expect(formatLocalTime('Mars/Olympus_Mons', now)).toBeNull();
  });
});

describe('plural', () => {
  it('picks the word for the count', () => {
    expect(plural(1, 'device', 'devices')).toBe('1 device');
    expect(plural(3, 'device', 'devices')).toBe('3 devices');
  });
});
