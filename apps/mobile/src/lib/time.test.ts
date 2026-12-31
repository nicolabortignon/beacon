import { describe, expect, it } from 'vitest';
import { DAY_MS, HOUR_MS, MINUTE_MS, formatDate, formatDateTime, formatLocalTime, formatTimeAgo, parseTime } from './time';

// Noon UTC falls on the same calendar day in every time zone from UTC-11 to UTC+11.
const NOW = Date.parse('2026-12-30T12:00:00Z');

describe('formatTimeAgo', () => {
  it('uses the largest unit that fits', () => {
    expect(formatTimeAgo(NOW - 30_000, NOW)).toBe('just now');
    expect(formatTimeAgo(NOW - 5 * MINUTE_MS, NOW)).toBe('5 minutes ago');
    expect(formatTimeAgo(NOW - HOUR_MS, NOW)).toBe('1 hour ago');
    expect(formatTimeAgo(NOW - 5 * HOUR_MS, NOW)).toBe('5 hours ago');
    expect(formatTimeAgo(NOW - 30 * HOUR_MS, NOW)).toBe('yesterday');
    expect(formatTimeAgo(NOW - 3 * DAY_MS, NOW)).toBe('3 days ago');
    expect(formatTimeAgo(Date.parse('2026-12-01T12:00:00Z'), NOW)).toBe('on 1 Dec 2026');
  });

  it('treats times in the future as just now', () => {
    expect(formatTimeAgo(NOW + HOUR_MS, NOW)).toBe('just now');
  });
});

describe('formatDate', () => {
  it('writes day, short month and year', () => {
    expect(formatDate(Date.parse('2026-03-09T12:00:00Z'))).toBe('9 Mar 2026');
  });
});

describe('formatDateTime', () => {
  it('adds the time of day on a 24-hour clock', () => {
    const local = new Date(2026, 11, 31, 9, 5).getTime();
    expect(formatDateTime(local)).toBe('31 Dec 2026 at 09:05');
  });
});

describe('parseTime', () => {
  it('returns null for missing or malformed timestamps', () => {
    expect(parseTime('2026-12-30T12:00:00Z')).toBe(NOW);
    expect(parseTime(null)).toBeNull();
    expect(parseTime('yesterday')).toBeNull();
  });
});

describe('formatLocalTime', () => {
  it('shows the 24-hour time in a time zone', () => {
    expect(formatLocalTime('Europe/London', NOW)).toBe('12:00');
    expect(formatLocalTime('Asia/Tokyo', NOW)).toBe('21:00');
  });

  it('returns null for an unknown or missing zone', () => {
    expect(formatLocalTime('Mars/Olympus_Mons', NOW)).toBeNull();
    expect(formatLocalTime(null, NOW)).toBeNull();
  });
});
