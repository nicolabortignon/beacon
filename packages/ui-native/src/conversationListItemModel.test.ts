import { typeRamp } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import { avatarGroupContents, avatarRowWidth, overflowLabel, overflowLabelFont } from './avatarGroupModel';
import {
  CONVERSATION_AVATAR_SIZE,
  CONVERSATION_AVATAR_SLOT,
  GROUP_AVATAR_MAX,
  GROUP_AVATAR_SIZE,
  conversationLabel,
  conversationPreview,
  conversationTime,
  groupAvatar,
  hasUnread,
  memberCountLabel,
} from './conversationListItemModel';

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

describe('groupAvatar', () => {
  const members = ['Ada Lovelace', 'Ben Okafor', 'Cy Twombly', 'Dana Scully', 'Ed Norton'].map((name, index) => ({ id: `u${index}`, name }));

  it('counts everyone but the reader, so a group of 20 shows 3 avatars and "+16"', () => {
    const group = groupAvatar(members, 20);
    expect(group).toEqual({ people: members, total: 19 });
    const { visible, overflow } = avatarGroupContents(group!.people, GROUP_AVATAR_MAX, group!.total);
    expect(visible.map((person) => person.name)).toEqual(['Ada Lovelace', 'Ben Okafor', 'Cy Twombly']);
    expect(overflowLabel(overflow)).toBe('+16');
  });

  it('shows no "+N" for a group of 3 or 4, whose others all show', () => {
    const three = groupAvatar(members.slice(0, 2), 3);
    expect(three).toEqual({ people: members.slice(0, 2), total: 2 });
    expect(overflowLabel(avatarGroupContents(three!.people, GROUP_AVATAR_MAX, three!.total).overflow)).toBeNull();
    const four = groupAvatar(members.slice(0, 3), 4);
    const { visible, overflow } = avatarGroupContents(four!.people, GROUP_AVATAR_MAX, four!.total);
    expect(visible).toHaveLength(3);
    expect(overflowLabel(overflow)).toBeNull();
  });

  it('is nothing for a one-to-one, or a group with no one else listed: the row shows one avatar', () => {
    expect(groupAvatar(undefined, undefined)).toBeNull();
    expect(groupAvatar(undefined, 2)).toBeNull();
    expect(groupAvatar([], 1)).toBeNull();
  });

  it('counts the members listed when the count is missing or too small', () => {
    expect(groupAvatar(members, undefined)?.total).toBe(5);
    expect(groupAvatar(members, 3)?.total).toBe(5);
    expect(groupAvatar(members, Number.NaN)?.total).toBe(5);
  });

  it('gives every row a leading slot as wide as a group’s three avatars, so names line up', () => {
    const width = avatarRowWidth(GROUP_AVATAR_MAX, GROUP_AVATAR_SIZE);
    expect(width).toBe(50);
    expect(CONVERSATION_AVATAR_SLOT).toBe(width);
    // A one-to-one's avatar fits it, centred, 5pt in from each edge.
    expect(CONVERSATION_AVATAR_SLOT - CONVERSATION_AVATAR_SIZE).toBe(10);
    // "+N" under the avatars is Geist Mono 12 on a 16pt line, each character 0.6 of the size wide:
    // the group is no taller than a one-to-one's avatar.
    expect(overflowLabelFont(GROUP_AVATAR_SIZE)).toEqual({ variant: 'meta' });
    const meta = typeRamp.mobile.meta;
    expect(GROUP_AVATAR_SIZE + meta.lineHeight).toBeLessThanOrEqual(CONVERSATION_AVATAR_SIZE);
    // A group of 250, the most there can be: the reader, 3 avatars and "+246".
    const widest = overflowLabel(250 - 1 - GROUP_AVATAR_MAX)!;
    expect(widest).toBe('+246');
    expect(widest.length * meta.fontSize * 0.6).toBeLessThanOrEqual(CONVERSATION_AVATAR_SLOT);
  });
});

describe('memberCountLabel', () => {
  it('says how many people, the reader included', () => {
    expect(memberCountLabel(20)).toBe('20 people');
    expect(memberCountLabel(1)).toBe('1 person');
  });

  it('is empty without a count, or for one that isn’t', () => {
    expect(memberCountLabel(undefined)).toBe('');
    expect(memberCountLabel(0)).toBe('');
    expect(memberCountLabel(2.5)).toBe('');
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

  it('says a one-to-one’s other person is active now after their name, as the dot on their avatar shows', () => {
    const direct = { name: 'Ada Lovelace', unreadCount: 2, time: '5 minutes ago', excerpt: 'see you at 3' };
    expect(conversationLabel({ ...direct, isActive: true })).toBe('Ada Lovelace, active now, 2 unread, 5 minutes ago. see you at 3');
    expect(conversationLabel({ ...direct, isActive: false })).toBe('Ada Lovelace, 2 unread, 5 minutes ago. see you at 3');
    // A group shows no dot, so says nothing of it.
    expect(conversationLabel({ ...row, memberCount: 20, isActive: true })).toBe('Design team, 20 people, 3 unread, 5 minutes ago. Ada: see you at 3');
  });

  it('says a group’s size after its name, which its avatars’ "+N" shows the eye', () => {
    expect(conversationLabel({ ...row, memberCount: 20 })).toBe('Design team, 20 people, 3 unread, 5 minutes ago. Ada: see you at 3');
    expect(conversationLabel({ ...row, memberCount: 20, unreadCount: 0, excerpt: null })).toBe('Design team, 20 people, 5 minutes ago');
  });

  it('is the same for a one-to-one, which has no member count', () => {
    const direct = { name: 'Ada Lovelace', unreadCount: 1, time: 'just now', excerpt: 'Hi' };
    expect(conversationLabel(direct)).toBe('Ada Lovelace, 1 unread, just now. Hi');
  });

  it('says what a deleted last message’s tombstone says, in place of the excerpt', () => {
    const removed = { name: 'All hands', memberCount: 20, unreadCount: 0, time: '10 minutes ago', excerpt: null };
    expect(conversationLabel({ ...removed, lastMessageDeletion: { deletedAt: '2027-01-01T11:00:00Z', removedByModerator: true } })).toBe(
      'All hands, 20 people, 10 minutes ago. Removed by a moderator',
    );
    expect(conversationLabel({ ...row, lastMessageDeletion: { deletedAt: '2027-01-01T11:00:00Z', removedByModerator: false } })).toBe(
      'Design team, 3 unread, 5 minutes ago. This message was deleted',
    );
  });
});

describe('conversationPreview', () => {
  const removal = { deletedAt: '2027-01-01T11:00:00Z', removedByModerator: true };

  it('is the excerpt, trimmed, for a message that’s there', () => {
    expect(conversationPreview(' Ada: see you at 3 ')).toEqual({ text: 'Ada: see you at 3', isTombstone: false });
    expect(conversationPreview('Hi', { deletedAt: null, removedByModerator: false })).toEqual({ text: 'Hi', isTombstone: false });
  });

  it('is what the thread’s tombstone says for a deleted one, whatever the excerpt', () => {
    expect(conversationPreview(null, removal)).toEqual({ text: 'Removed by a moderator', isTombstone: true });
    expect(conversationPreview('Stale text', removal)).toEqual({ text: 'Removed by a moderator', isTombstone: true });
    expect(conversationPreview(undefined, { ...removal, removedByModerator: false })).toEqual({ text: 'This message was deleted', isTombstone: true });
  });

  it('is nothing without a message, or without text', () => {
    expect(conversationPreview(undefined)).toBeNull();
    expect(conversationPreview(null)).toBeNull();
    expect(conversationPreview('   ')).toBeNull();
  });
});
