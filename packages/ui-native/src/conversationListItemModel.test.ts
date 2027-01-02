import { describe, expect, it } from 'vitest';
import { conversationLabel, conversationTime, hasUnread } from './conversationListItemModel';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe('conversationTime', () => {
  // Local time, so the dates read the same in any time zone.
  const now = new Date(2027, 0, 13, 15, 0).getTime();
  const ago = (ms: number) => new Date(now - ms).toISOString();

  it('says "just now" for under 2 minutes, and for a time ahead of a fast clock', () => {
    expect(conversationTime(ago(0), now)).toBe('just now');
    expect(conversationTime(ago(2 * MINUTE - 1), now)).toBe('just now');
    expect(conversationTime(ago(-5 * MINUTE), now)).toBe('just now');
  });

  it('counts minutes, then hours, as the notifications list does', () => {
    expect(conversationTime(ago(2 * MINUTE), now)).toBe('2 minutes ago');
    expect(conversationTime(ago(59 * MINUTE), now)).toBe('59 minutes ago');
    expect(conversationTime(ago(HOUR), now)).toBe('1 hour ago');
    expect(conversationTime(ago(23 * HOUR + 59 * MINUTE), now)).toBe('23 hours ago');
  });

  it('says "yesterday", then counts days up to a week', () => {
    expect(conversationTime(ago(DAY), now)).toBe('yesterday');
    expect(conversationTime(ago(2 * DAY), now)).toBe('2 days ago');
    expect(conversationTime(ago(7 * DAY - 1), now)).toBe('6 days ago');
  });

  it('gives the date from a week ago', () => {
    expect(conversationTime(new Date(2027, 0, 6, 9, 0).toISOString(), now)).toBe('on 6 Jan 2027');
    expect(conversationTime(new Date(2026, 11, 12, 9, 0).toISOString(), now)).toBe('on 12 Dec 2026');
  });

  it('takes the time now as a Date too', () => {
    expect(conversationTime(ago(5 * MINUTE), new Date(now))).toBe('5 minutes ago');
  });

  it('is empty for an unreadable time', () => {
    expect(conversationTime('not a date', now)).toBe('');
  });
});

describe('hasUnread', () => {
  it('is true for a count the badge shows, up to and past 99', () => {
    expect(hasUnread(1)).toBe(true);
    expect(hasUnread(100)).toBe(true);
  });

  it('is false for nothing unread, and for counts the badge wouldn\'t show', () => {
    expect(hasUnread(0)).toBe(false);
    expect(hasUnread(-1)).toBe(false);
    expect(hasUnread(1.5)).toBe(false);
  });
});

describe('conversationLabel', () => {
  const row = { name: 'Design team', unreadCount: 3, time: '5 minutes ago', excerpt: 'Ada: see you at 3' };

  it('says the name, the unread count and the time, then the excerpt after a full stop', () => {
    expect(conversationLabel(row)).toBe('Design team, 3 unread, 5 minutes ago. Ada: see you at 3');
  });

  it('says "99+ unread" from 100, as the badge shows it', () => {
    expect(conversationLabel({ ...row, unreadCount: 100 })).toBe('Design team, 99+ unread, 5 minutes ago. Ada: see you at 3');
  });

  it('leaves the count out when nothing is unread', () => {
    expect(conversationLabel({ ...row, unreadCount: 0 })).toBe('Design team, 5 minutes ago. Ada: see you at 3');
  });

  it('ends at the time without an excerpt, or with a blank one', () => {
    expect(conversationLabel({ ...row, excerpt: undefined })).toBe('Design team, 3 unread, 5 minutes ago');
    expect(conversationLabel({ ...row, excerpt: '  ' })).toBe('Design team, 3 unread, 5 minutes ago');
  });

  it('leaves out a time that could not be read, rather than a dangling comma', () => {
    expect(conversationLabel({ ...row, time: '' })).toBe('Design team, 3 unread. Ada: see you at 3');
  });
});
