import { colors } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import {
  ANNOUNCEMENT_MAX_LENGTH,
  appendsOwnMessage,
  bubbleColors,
  UNREAD_LINE_INSET,
  UNREAD_LINE_LABEL,
  cutText,
  dayLabel,
  firstUnreadMessageId,
  formatMessageTime,
  groupMessages,
  INITIAL_ROWS,
  initialRowsToRender,
  isNearEnd,
  messageLabel,
  newMessageAnnouncement,
  openingStep,
  QUOTE_FOCUS_SETTLE_MS,
  QUOTE_FOCUS_TIMEOUT_MS,
  quoteFocusStep,
  receiptText,
  shouldLoadOlder,
  startLine,
  showsNewMessages,
  threadColors,
  threadRows,
  isTombstone,
  tombstoneColors,
  tombstoneText,
  typingText,
  announcesTyping,
  TYPING_ANNOUNCEMENT_GAP_MS,
  unreadLineColors,
  unreadLineScrollOffset,
  type ChatMessage,
  type ChatMessageRow,
  type ChatThreadRow,
  messageAvatar,
  BUBBLE_MAX_WIDTH_RATIO,
  messageParts,
  spokenContent,
  isEdited,
  messageActionItems,
  messageActionsTitle,
  sheetMessageGone,
  quoteContent,
  quoteLabel,
  reactionChipLabel,
  reactionChipText,
  reactionsLabel,
  quoteColors,
  type ChatMessageQuote,
  type ChatReaction,
} from './chatThreadModel';

const schemes = ['light', 'dark'] as const;

/** An ISO timestamp for a local date and time, so the tests pass in any time zone. */
function at(year: number, month: number, day: number, hour: number, minute: number, second = 0): string {
  return new Date(year, month - 1, day, hour, minute, second).toISOString();
}

function msg(id: string, sentAt: string, overrides: Partial<ChatMessage> = {}): ChatMessage {
  return { id, authorId: 'ada', authorName: 'Ada Lovelace', text: `Message ${id}`, sentAt, isOwn: false, ...overrides };
}

const own = { authorId: 'me', authorName: 'Grace Hopper', isOwn: true } as const;
const ben = { authorId: 'ben', authorName: 'Ben Carter' } as const;

function messageRows(rows: readonly ChatThreadRow[]): ChatMessageRow[] {
  return rows.filter((row): row is ChatMessageRow => row.kind === 'message');
}

// WCAG 2.x contrast ratio of two `rgb(r, g, b)` colours.
function luminance(rgb: string): number {
  const [r, g, b] = (rgb.match(/\d+/g) ?? []).map((part) => {
    const s = Number(part) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}
function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

describe('groupMessages', () => {
  it('groups consecutive messages from the same author', () => {
    const groups = groupMessages([msg('1', at(2027, 1, 5, 14, 0)), msg('2', at(2027, 1, 5, 14, 1)), msg('3', at(2027, 1, 5, 14, 2))]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ key: '1', authorId: 'ada', authorName: 'Ada Lovelace', isOwn: false });
    expect(groups[0]?.messages.map((m) => m.id)).toEqual(['1', '2', '3']);
  });

  it('keeps a message exactly 5 minutes after the one before it in the group, and starts a new one a second later', () => {
    const inclusive = groupMessages([msg('1', at(2027, 1, 5, 14, 0)), msg('2', at(2027, 1, 5, 14, 5, 0))]);
    expect(inclusive.map((group) => group.messages.length)).toEqual([2]);
    const over = groupMessages([msg('1', at(2027, 1, 5, 14, 0)), msg('2', at(2027, 1, 5, 14, 5, 1))]);
    expect(over.map((group) => group.messages.length)).toEqual([1, 1]);
  });

  it('measures each gap from the message before, not from the start of the group', () => {
    const groups = groupMessages([msg('1', at(2027, 1, 5, 14, 0)), msg('2', at(2027, 1, 5, 14, 4)), msg('3', at(2027, 1, 5, 14, 8))]);
    expect(groups.map((group) => group.messages.length)).toEqual([3]);
  });

  it('starts a new group when someone else writes in between', () => {
    const groups = groupMessages([
      msg('1', at(2027, 1, 5, 14, 0)),
      msg('2', at(2027, 1, 5, 14, 1), ben),
      msg('3', at(2027, 1, 5, 14, 2)),
      msg('4', at(2027, 1, 5, 14, 3), own),
    ]);
    expect(groups.map((group) => [group.authorId, group.messages.length])).toEqual([
      ['ada', 1],
      ['ben', 1],
      ['ada', 1],
      ['me', 1],
    ]);
    expect(groups[3]?.isOwn).toBe(true);
  });

  it('splits a group at local midnight, even within 5 minutes', () => {
    const groups = groupMessages([msg('1', at(2027, 1, 5, 23, 58)), msg('2', at(2027, 1, 6, 0, 1))]);
    expect(groups.map((group) => group.key)).toEqual(['1', '2']);
  });

  it('starts a new group when a message is timed earlier than the one before it', () => {
    const groups = groupMessages([msg('1', at(2027, 1, 5, 14, 2)), msg('2', at(2027, 1, 5, 14, 1))]);
    expect(groups.map((group) => group.key)).toEqual(['1', '2']);
  });

  it('never groups messages whose time is unreadable', () => {
    const groups = groupMessages([msg('1', at(2027, 1, 5, 14, 0)), msg('2', 'not a date'), msg('3', 'not a date')]);
    expect(groups).toHaveLength(3);
  });

  it('has no groups for no messages', () => {
    expect(groupMessages([])).toEqual([]);
  });

  it('starts a new group at the message it is told to, even from the same author within 5 minutes', () => {
    const messages = [msg('1', at(2027, 1, 5, 14, 0)), msg('2', at(2027, 1, 5, 14, 1)), msg('3', at(2027, 1, 5, 14, 2))];
    expect(groupMessages(messages, '2').map((group) => group.messages.map((m) => m.id))).toEqual([['1'], ['2', '3']]);
    expect(groupMessages(messages, 'missing').map((group) => group.messages.length)).toEqual([3]);
  });
});

describe('firstUnreadMessageId', () => {
  const messages = [
    msg('1', at(2027, 1, 5, 14, 0)),
    msg('2', at(2027, 1, 5, 14, 1), own),
    msg('3', at(2027, 1, 5, 14, 2), own),
    msg('4', at(2027, 1, 5, 14, 3), ben),
    msg('5', at(2027, 1, 5, 14, 4)),
  ];

  it('is the first message from someone else after the last read one', () => {
    expect(firstUnreadMessageId(messages, '3')).toBe('4');
    expect(firstUnreadMessageId(messages, '4')).toBe('5');
  });

  it("skips the reader's own messages after the last read one", () => {
    expect(firstUnreadMessageId(messages, '1')).toBe('4');
  });

  it('is undefined without a last read message', () => {
    expect(firstUnreadMessageId(messages, undefined)).toBeUndefined();
  });

  it("is undefined when the last read message isn't loaded (older than the page, or deleted), rather than guessing", () => {
    expect(firstUnreadMessageId(messages, '0')).toBeUndefined();
    expect(firstUnreadMessageId([], '1')).toBeUndefined();
  });

  it('is undefined when nobody else has written since', () => {
    expect(firstUnreadMessageId(messages, '5')).toBeUndefined();
    expect(firstUnreadMessageId(messages.slice(0, 3), '1')).toBeUndefined();
  });
});

describe('dayLabel', () => {
  const now = new Date(2027, 0, 13, 0, 10); // Wednesday 13 January 2027, ten past midnight

  it('says "Today" for any time on the same local day, earlier or later', () => {
    expect(dayLabel(at(2027, 1, 13, 0, 0), now)).toBe('Today');
    expect(dayLabel(at(2027, 1, 13, 23, 59), now)).toBe('Today');
  });

  it('says "Yesterday" for the local day before, however many hours ago', () => {
    expect(dayLabel(at(2027, 1, 12, 23, 50), now)).toBe('Yesterday');
    expect(dayLabel(at(2027, 1, 12, 0, 0), now.getTime())).toBe('Yesterday');
  });

  it('names the weekday for 2 to 6 days ago', () => {
    expect(dayLabel(at(2027, 1, 11, 9, 0), now)).toBe('Monday');
    expect(dayLabel(at(2027, 1, 7, 9, 0), now)).toBe('Thursday');
  });

  it('says "Today" for a day ahead of a fast clock', () => {
    expect(dayLabel(at(2027, 1, 14, 9, 0), now)).toBe('Today');
    expect(dayLabel(at(2027, 2, 1, 9, 0), now)).toBe('Today');
  });

  it('gives the date in en-GB from 7 days ago', () => {
    expect(dayLabel(at(2027, 1, 6, 9, 0), now)).toBe('6 Jan 2027');
    expect(dayLabel(at(2027, 1, 5, 9, 0), now)).toBe('5 Jan 2027');
    const september = new Date(2026, 8, 15, 9, 0);
    const expected = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(september);
    expect(dayLabel(september, now)).toBe(expected);
  });

  it('is empty for an unreadable time', () => {
    expect(dayLabel('not a date', now)).toBe('');
  });
});

describe('formatMessageTime', () => {
  it('gives the local time of day on the 24-hour clock', () => {
    expect(formatMessageTime(at(2027, 1, 5, 14, 5))).toBe('14:05');
    expect(formatMessageTime(at(2027, 1, 5, 9, 5))).toBe('09:05');
    expect(formatMessageTime(new Date(2027, 0, 5, 0, 0))).toBe('00:00');
  });

  it('is empty for an unreadable time', () => {
    expect(formatMessageTime('not a date')).toBe('');
  });
});

describe('receiptText', () => {
  it('says where an own message has got to', () => {
    expect(receiptText('sending')).toBe('Sending…');
    expect(receiptText('sent')).toBe('Sent');
    expect(receiptText('seen')).toBe('Seen');
    expect(receiptText('failed')).toBe('Not sent');
    expect(receiptText(undefined)).toBeNull();
  });
});

describe('typingText', () => {
  it('names one or two people, and stops naming at three', () => {
    expect(typingText(['Ada Lovelace'])).toBe('Ada Lovelace is typing…');
    expect(typingText(['Ada Lovelace', 'Ben Carter'])).toBe('Ada Lovelace and Ben Carter are typing…');
    expect(typingText(['Ada Lovelace', 'Ben Carter', 'Chen Wei'])).toBe('Several people are typing…');
  });

  it('is nothing when nobody is typing', () => {
    expect(typingText([])).toBeNull();
  });
});

describe('announcesTyping', () => {
  const line = 'Ada Lovelace is typing…';

  it('reads the line out when it appears', () => {
    expect(announcesTyping(null, line, null, 10_000)).toBe(true);
  });

  it('says nothing while it stays, changes, or goes', () => {
    expect(announcesTyping(line, line, 0, 10_000)).toBe(false);
    expect(announcesTyping(line, 'Ada Lovelace and Ben Carter are typing…', 0, 10_000)).toBe(false);
    expect(announcesTyping(line, null, 0, 10_000)).toBe(false);
    expect(announcesTyping(null, null, null, 10_000)).toBe(false);
  });

  it('reads it out at most once in 30 seconds, however often it comes back', () => {
    expect(TYPING_ANNOUNCEMENT_GAP_MS).toBe(30_000);
    expect(announcesTyping(null, line, 10_000, 39_999)).toBe(false);
    expect(announcesTyping(null, line, 10_000, 40_000)).toBe(true);
  });
});

describe('messageLabel', () => {
  it('reads the author, the time and the text', () => {
    expect(messageLabel(msg('1', at(2027, 1, 5, 14, 5), { text: 'Lunch at one?' }))).toBe('Ada Lovelace, 14:05: Lunch at one?');
  });

  it('says "You" for own messages, and adds "Not sent" when sending failed', () => {
    const mine = msg('1', at(2027, 1, 5, 14, 5), { ...own, text: 'Yes', status: 'seen' });
    expect(messageLabel(mine)).toBe('You, 14:05: Yes');
    expect(messageLabel({ ...mine, status: 'sending' })).toBe('You, 14:05: Yes');
    expect(messageLabel({ ...mine, status: 'failed' })).toBe('You, 14:05: Yes, Not sent');
  });

  it('says what the attachments are, after the text or in its place', () => {
    const sent = at(2027, 1, 5, 14, 5);
    expect(messageLabel(msg('1', sent, { text: 'Sounds good', attachmentSummary: '2 photos' }))).toBe('Ada Lovelace, 14:05: Sounds good. 2 photos');
    expect(messageLabel(msg('1', sent, { ...own, text: '', attachmentSummary: 'File', status: 'failed' }))).toBe('You, 14:05: File, Not sent');
    // A deleted message has none.
    expect(messageLabel(msg('1', sent, { text: '', attachmentSummary: 'Photo', deletedAt: '2027-01-05T15:00:00Z' }))).toBe(
      'Ada Lovelace, 14:05: This message was deleted',
    );
  });
});

describe('spokenContent', () => {
  it('reads the text, then what the attachments are', () => {
    expect(spokenContent({ text: 'Sounds good', attachmentSummary: '2 photos' })).toBe('Sounds good. 2 photos');
    // No second full stop after the text's own.
    expect(spokenContent({ text: 'Here you go!', attachmentSummary: 'File' })).toBe('Here you go! File');
    expect(spokenContent({ text: 'Which one?', attachmentSummary: '2 photos' })).toBe('Which one? 2 photos');
  });

  it('reads the attachments alone for a message without text, and the text alone without attachments', () => {
    expect(spokenContent({ text: '', attachmentSummary: 'Photo' })).toBe('Photo');
    expect(spokenContent({ text: 'Lunch?' })).toBe('Lunch?');
    expect(spokenContent({ text: 'Lunch?', attachmentSummary: ' ' })).toBe('Lunch?');
  });
});

describe('messageParts', () => {
  const photo = msg('1', at(2027, 1, 5, 14, 5), { text: '', attachmentSummary: 'Photo' });

  it('draws the bubble alone for a message without attachments', () => {
    expect(messageParts(msg('1', at(2027, 1, 5, 14, 5)), { groupStart: true, canDrawAttachments: true })).toEqual({
      bubble: true,
      attachments: false,
      labelOnAttachments: false,
    });
  });

  it('draws the attachments under the bubble of a message with text', () => {
    expect(messageParts({ ...photo, text: 'Look' }, { groupStart: false, canDrawAttachments: true })).toEqual({
      bubble: true,
      attachments: true,
      labelOnAttachments: false,
    });
  });

  it('draws no empty bubble for a message with only attachments', () => {
    // Its header carries its label.
    expect(messageParts(photo, { groupStart: true, canDrawAttachments: true })).toEqual({ bubble: false, attachments: true, labelOnAttachments: false });
    // Nothing else of it shows, so its first attachment says whose it is and when.
    expect(messageParts(photo, { groupStart: false, canDrawAttachments: true })).toEqual({ bubble: false, attachments: true, labelOnAttachments: true });
  });

  it('puts what the attachments are in the bubble when the thread can’t draw them', () => {
    expect(messageParts(photo, { groupStart: false, canDrawAttachments: false })).toEqual({ bubble: true, attachments: false, labelOnAttachments: false });
  });

  it('keeps the bubble of a reply with only attachments, for its quote', () => {
    const reply = { ...photo, quote: { state: 'unavailable' } as const };
    expect(messageParts(reply, { groupStart: false, canDrawAttachments: true })).toEqual({ bubble: true, attachments: true, labelOnAttachments: false });
  });

  it('shows a deleted message’s tombstone in the bubble’s place, with no attachments', () => {
    expect(messageParts({ ...photo, deletedAt: '2027-01-05T15:00:00Z' }, { groupStart: false, canDrawAttachments: true })).toEqual({
      bubble: true,
      attachments: false,
      labelOnAttachments: false,
    });
  });

  it('keeps bubbles to 80% of the thread', () => {
    expect(BUBBLE_MAX_WIDTH_RATIO).toBe(0.8);
  });
});

describe('threadRows', () => {
  const now = new Date(2027, 0, 13, 15, 0);

  it('puts a day separator before the first message of each local day', () => {
    const rows = threadRows(
      [msg('1', at(2027, 1, 12, 9, 0)), msg('2', at(2027, 1, 12, 17, 0)), msg('3', at(2027, 1, 13, 8, 0)), msg('4', at(2027, 1, 13, 8, 1))],
      now,
    );
    expect(rows.map((row) => (row.kind === 'day' ? row.label : row.key))).toEqual(['Yesterday', '1', '2', 'Today', '3', '4']);
    const keys = rows.map((row) => row.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('marks where each group starts and ends, and gives every message its time and label', () => {
    const rows = messageRows(
      threadRows(
        [msg('1', at(2027, 1, 13, 9, 0)), msg('2', at(2027, 1, 13, 9, 1)), msg('3', at(2027, 1, 13, 9, 2), ben), msg('4', at(2027, 1, 13, 9, 30), ben)],
        now,
      ),
    );
    expect(rows.map((row) => [row.key, row.groupStart, row.groupEnd])).toEqual([
      ['1', true, false],
      ['2', false, true],
      ['3', true, true],
      ['4', true, true],
    ]);
    expect(rows[2]).toMatchObject({ time: '09:02', label: 'Ben Carter, 09:02: Message 3' });
  });

  it('shows the receipt only under the last own message, even when others wrote after it', () => {
    const rows = messageRows(
      threadRows(
        [
          msg('1', at(2027, 1, 13, 9, 0), { ...own, status: 'seen' }),
          msg('2', at(2027, 1, 13, 9, 1), { ...own, status: 'seen' }),
          msg('3', at(2027, 1, 13, 9, 2)),
          msg('4', at(2027, 1, 13, 9, 3), { ...own, status: 'sent' }),
          msg('5', at(2027, 1, 13, 9, 4), { ...ben, status: 'sent' }),
        ],
        now,
      ),
    );
    expect(rows.map((row) => row.receipt)).toEqual([null, null, null, { text: 'Sent', failed: false }, null]);
  });

  it('keeps "Not sent" on every failed message, wherever it is', () => {
    const rows = messageRows(
      threadRows(
        [
          msg('1', at(2027, 1, 13, 9, 0), { ...own, status: 'failed' }),
          msg('2', at(2027, 1, 13, 9, 1), { ...own, status: 'sending' }),
          msg('3', at(2027, 1, 13, 9, 2), { ...own, status: 'failed' }),
        ],
        now,
      ),
    );
    expect(rows.map((row) => row.receipt)).toEqual([
      { text: 'Not sent', failed: true },
      null,
      { text: 'Not sent', failed: true },
    ]);
  });

  it('shows no receipt when the last own message has no status', () => {
    const rows = messageRows(threadRows([msg('1', at(2027, 1, 13, 9, 0), { ...own, status: 'seen' }), msg('2', at(2027, 1, 13, 9, 1), own)], now));
    expect(rows.map((row) => row.receipt)).toEqual([null, null]);
  });

  it('accepts the time now as a number', () => {
    const rows = threadRows([msg('1', at(2027, 1, 13, 9, 0))], now.getTime());
    expect(rows[0]).toEqual({ kind: 'day', key: expect.any(String), label: 'Today' });
  });

  it('puts the "Unread messages" line before the first unread message, which starts a new group', () => {
    const messages = [msg('1', at(2027, 1, 13, 9, 0)), msg('2', at(2027, 1, 13, 9, 1)), msg('3', at(2027, 1, 13, 9, 2))];
    const rows = threadRows(messages, now, '2');
    expect(rows.map((row) => (row.kind === 'message' ? row.key : row.label))).toEqual(['Today', '1', UNREAD_LINE_LABEL, '2', '3']);
    expect(UNREAD_LINE_LABEL).toBe('Unread messages');
    expect(rows[2]).toEqual({ kind: 'unread', key: 'unread:2', label: 'Unread messages' });
    // Ada's name and initials show again after the line.
    expect(messageRows(rows).map((row) => [row.key, row.groupStart, row.groupEnd])).toEqual([
      ['1', true, true],
      ['2', true, false],
      ['3', false, true],
    ]);
    const keys = rows.map((row) => row.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('puts the line after the day separator when the first unread message starts a day', () => {
    const rows = threadRows([msg('1', at(2027, 1, 12, 17, 0)), msg('2', at(2027, 1, 13, 8, 0), ben)], now, '2');
    expect(rows.map((row) => (row.kind === 'message' ? row.key : row.label))).toEqual(['Yesterday', '1', 'Today', UNREAD_LINE_LABEL, '2']);
  });

  it("draws no line without a first unread message, or for one that isn't in the thread", () => {
    const messages = [msg('1', at(2027, 1, 13, 9, 0)), msg('2', at(2027, 1, 13, 9, 1))];
    expect(threadRows(messages, now).some((row) => row.kind === 'unread')).toBe(false);
    expect(threadRows(messages, now, undefined).some((row) => row.kind === 'unread')).toBe(false);
    expect(threadRows(messages, now, 'missing').some((row) => row.kind === 'unread')).toBe(false);
  });
});

describe('unreadLineScrollOffset', () => {
  it('opens with the line 12 points below the top of the view', () => {
    expect(UNREAD_LINE_INSET).toBe(12);
    expect(unreadLineScrollOffset({ lineOffset: 800, contentHeight: 3000, viewportHeight: 600 })).toBe(788);
  });

  it('opens at the latest message (null) when everything from the line down fits in the view', () => {
    expect(unreadLineScrollOffset({ lineOffset: 2600, contentHeight: 3000, viewportHeight: 600 })).toBeNull();
    // Exactly fits: the line 12 points below the top, the latest message at the bottom.
    expect(unreadLineScrollOffset({ lineOffset: 2412, contentHeight: 3000, viewportHeight: 600 })).toBeNull();
    expect(unreadLineScrollOffset({ lineOffset: 2411, contentHeight: 3000, viewportHeight: 600 })).toBe(2399);
  });

  it('opens at the latest message when the whole thread fits', () => {
    expect(unreadLineScrollOffset({ lineOffset: 100, contentHeight: 500, viewportHeight: 600 })).toBeNull();
  });

  it('never scrolls above the top of the thread', () => {
    expect(unreadLineScrollOffset({ lineOffset: 5, contentHeight: 3000, viewportHeight: 600 })).toBe(0);
  });

  it('takes another inset', () => {
    expect(unreadLineScrollOffset({ lineOffset: 800, contentHeight: 3000, viewportHeight: 600 }, 24)).toBe(776);
  });
});

describe('initialRowsToRender', () => {
  it('draws a page of rows at first, so the jump to the latest message lands exactly', () => {
    expect(INITIAL_ROWS).toBe(50);
    expect(initialRowsToRender(200, -1)).toBe(50);
    expect(initialRowsToRender(30, -1)).toBe(30);
    expect(initialRowsToRender(3, -1)).toBe(10);
    expect(initialRowsToRender(200, 20)).toBe(50);
  });

  it('draws as far as the unread line when that is further, since the opening jump needs its position', () => {
    expect(initialRowsToRender(200, 120)).toBe(121);
  });

  it("stays at the count it opened with as older pages load above, so rows above the line don't pile up", () => {
    const opened = initialRowsToRender(200, 120);
    // Two older pages loaded: the line is now 240 rows further down.
    expect(initialRowsToRender(440, 360, opened)).toBe(121);
    expect(initialRowsToRender(300, -1, 50)).toBe(50);
  });
});

describe('openingStep', () => {
  const measured = { hasRows: true, hasLine: true, lineY: 800, contentHeight: 3000, viewportHeight: 600 };

  it("waits until the line's position and both heights are known", () => {
    expect(openingStep({ ...measured, lineY: null })).toEqual({ kind: 'wait' });
    expect(openingStep({ ...measured, contentHeight: 0 })).toEqual({ kind: 'wait' });
    expect(openingStep({ ...measured, viewportHeight: 0 })).toEqual({ kind: 'wait' });
    expect(openingStep({ ...measured, lineY: null, contentHeight: 0, viewportHeight: 0 })).toEqual({ kind: 'wait' });
  });

  it('opens with the line 12 points below the top of the view', () => {
    expect(openingStep(measured)).toEqual({ kind: 'offset', offset: 800 - UNREAD_LINE_INSET });
    // A line measured at the very top still opens at the top, never above it.
    expect(openingStep({ ...measured, lineY: 4 })).toEqual({ kind: 'offset', offset: 0 });
  });

  it('opens at the latest message when everything from the line down fits', () => {
    expect(openingStep({ ...measured, lineY: 2600 })).toEqual({ kind: 'latest' });
    expect(openingStep({ ...measured, lineY: 100, contentHeight: 500 })).toEqual({ kind: 'latest' });
  });

  it('opens at the latest message when there is no line, without waiting for measurements', () => {
    expect(openingStep({ hasRows: true, hasLine: false, lineY: null, contentHeight: 0, viewportHeight: 0 })).toEqual({ kind: 'latest' });
    expect(openingStep({ ...measured, hasLine: false })).toEqual({ kind: 'latest' });
  });

  it('waits while the thread is empty, and treats a page arriving in it as a load that opens the thread', () => {
    const empty = { hasRows: false, hasLine: false, lineY: null, contentHeight: 0, viewportHeight: 600 };
    expect(openingStep(empty)).toEqual({ kind: 'wait' });

    const page = [msg('1', at(2027, 1, 13, 9, 0)), msg('2', at(2027, 1, 13, 9, 1), own), msg('3', at(2027, 1, 13, 9, 2), ben)];
    // A load, not new messages: nothing is announced and no "New messages" button shows.
    expect(newMessageAnnouncement([], page)).toBeNull();
    expect(showsNewMessages(false, [], page, false)).toBe(false);
    // Once it's laid out, the thread opens, at the latest message or, with a line, at the line.
    expect(openingStep({ ...empty, hasRows: true, contentHeight: 240 })).toEqual({ kind: 'latest' });
    expect(openingStep({ ...empty, hasRows: true, hasLine: true, lineY: null, contentHeight: 3000 })).toEqual({ kind: 'wait' });
    expect(openingStep({ ...empty, hasRows: true, hasLine: true, lineY: 800, contentHeight: 3000 })).toEqual({ kind: 'offset', offset: 788 });
  });
});

describe('unreadLineColors', () => {
  it('is neutral: the text in neutral-subdued, the rule in the neutral visual grey', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      expect(unreadLineColors(c)).toEqual({ text: c.neutralSubduedContent, rule: c.neutralVisual });
    }
  });

  it('keeps the text at least 4.5:1, and the rule at least 3:1, against the thread in both schemes', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      const { background } = threadColors(c);
      const { text, rule } = unreadLineColors(c);
      expect(contrast(text, background), scheme).toBeGreaterThanOrEqual(4.5);
      expect(contrast(rule, background), scheme).toBeGreaterThanOrEqual(3);
    }
  });

  it('never uses the accent or informative blues, which are for the primary action (playbook A19)', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      const blues = [c.accentBackground, c.accentContent, c.informativeContent, c.informativeVisual];
      for (const colour of Object.values(unreadLineColors(c))) expect(blues, scheme).not.toContain(colour);
    }
  });

  it("stands apart from the day separators: darker words than their label, and a stronger rule than their hairline", () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      const { background, meta } = threadColors(c);
      const { text, rule } = unreadLineColors(c);
      expect(contrast(text, background), scheme).toBeGreaterThan(contrast(meta, background));
      expect(contrast(rule, background), scheme).toBeGreaterThan(contrast(c.gray[300], background));
    }
  });
});

describe('tombstones', () => {
  const now = new Date(2027, 0, 13, 15, 0);
  const removed = { text: '', deletedAt: at(2027, 1, 13, 14, 0), removedByModerator: true };
  const deleted = { text: '', deletedAt: at(2027, 1, 13, 14, 0), removedByModerator: false };

  it('say "Removed by a moderator" for a moderator’s removal, and "This message was deleted" for the author’s own', () => {
    expect(tombstoneText(removed)).toBe('Removed by a moderator');
    expect(tombstoneText({ removedByModerator: true })).toBe('Removed by a moderator');
    expect(tombstoneText(deleted)).toBe('This message was deleted');
    expect(isTombstone(deleted)).toBe(true);
  });

  it('are nothing for a message that’s there', () => {
    expect(tombstoneText({})).toBeNull();
    expect(tombstoneText({ deletedAt: null, removedByModerator: false })).toBeNull();
    expect(isTombstone(msg('1', at(2027, 1, 13, 9, 0)))).toBe(false);
  });

  it('say "You deleted this message" for the reader’s own deletion', () => {
    expect(tombstoneText({ ...deleted, isOwn: true })).toBe('You deleted this message');
    expect(tombstoneText({ ...removed, isOwn: true })).toBe('Removed by a moderator');
  });

  it('read as the author, the time and what the tombstone says', () => {
    expect(messageLabel(msg('1', at(2027, 1, 13, 9, 5), removed))).toBe('Ada Lovelace, 09:05: Removed by a moderator');
    expect(messageLabel(msg('1', at(2027, 1, 13, 9, 5), { ...own, ...deleted, status: 'sent' }))).toBe('You, 09:05: You deleted this message');
  });

  it('read nothing of an edit, a quote or reactions, which a deletion takes away', () => {
    const quote = { state: 'visible', targetId: '0', authorName: 'Ben Carter', text: 'see you at 3' } as const;
    const reactions = [{ type: 'like', emoji: '👍', label: 'Like', count: 3, isMine: true }];
    const gone = msg('1', at(2027, 1, 13, 9, 5), { ...deleted, editedAt: at(2027, 1, 13, 9, 6), quote, reactions });
    expect(messageLabel(gone)).toBe('Ada Lovelace, 09:05: This message was deleted');
    expect(isEdited(gone)).toBe(false);
  });

  it('keep their place, group and time in the thread, in place of the bubble and with no receipt', () => {
    const rows = messageRows(
      threadRows(
        [msg('1', at(2027, 1, 13, 9, 0)), msg('2', at(2027, 1, 13, 9, 1), removed), msg('3', at(2027, 1, 13, 9, 2)), msg('4', at(2027, 1, 13, 9, 3), { ...own, ...removed, status: 'sent' })],
        now,
      ),
    );
    expect(rows.map((row) => [row.key, row.groupStart, row.groupEnd, row.tombstone])).toEqual([
      ['1', true, false, null],
      ['2', false, false, 'Removed by a moderator'],
      ['3', false, true, null],
      ['4', true, true, 'Removed by a moderator'],
    ]);
    expect(rows[1]).toMatchObject({ time: '09:01', label: 'Ada Lovelace, 09:01: Removed by a moderator', receipt: null });
    // The reader's last message, but nothing to report on it.
    expect(rows[3]?.receipt).toBeNull();
  });

  it('aren’t counted as unread: the line goes before the next message there is to read', () => {
    const messages = [msg('1', at(2027, 1, 13, 9, 0), own), msg('2', at(2027, 1, 13, 9, 1), removed), msg('3', at(2027, 1, 13, 9, 2))];
    expect(firstUnreadMessageId(messages, '1')).toBe('3');
    expect(firstUnreadMessageId(messages.slice(0, 2), '1')).toBeUndefined();
  });

  it('aren’t announced', () => {
    const base = [msg('1', at(2027, 1, 13, 9, 0))];
    expect(newMessageAnnouncement(base, [...base, msg('2', at(2027, 1, 13, 9, 1), { ...ben, ...removed })])).toBeNull();
    const next = [...base, msg('2', at(2027, 1, 13, 9, 1), { ...ben, text: 'Hi' }), msg('3', at(2027, 1, 13, 9, 2), removed)];
    expect(newMessageAnnouncement(base, next)).toBe('Ben Carter: Hi');
    // Nor is a message turning into one in its place.
    expect(newMessageAnnouncement(base, [{ ...base[0]!, ...removed }])).toBeNull();
  });
});

describe('tombstoneColors', () => {
  it('has no fill of its own: a gray-400 outline, and the words in neutral-subdued', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      expect(tombstoneColors(c)).toEqual({ border: c.gray[400], text: c.neutralSubduedContent });
    }
  });

  it('keeps the words at least 4.5:1 against the thread in both schemes', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      expect(contrast(tombstoneColors(c).text, threadColors(c).background), scheme).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('newMessageAnnouncement', () => {
  const base = [msg('1', at(2027, 1, 13, 9, 0)), msg('2', at(2027, 1, 13, 9, 1), own)];

  it('announces nothing on the first render', () => {
    expect(newMessageAnnouncement(null, base)).toBeNull();
  });

  it('announces a message from someone else appended at the end, with the author first', () => {
    expect(newMessageAnnouncement(base, [...base, msg('3', at(2027, 1, 13, 9, 2), { ...ben, text: 'On my way' })])).toBe(
      'Ben Carter: On my way',
    );
  });

  it('announces only the newest message from someone else when several arrive at once', () => {
    const next = [...base, msg('3', at(2027, 1, 13, 9, 2), { ...ben, text: 'On my way' }), msg('4', at(2027, 1, 13, 9, 3), { text: 'Great' })];
    expect(newMessageAnnouncement(base, next)).toBe('Ada Lovelace: Great');
    const endingWithOwn = [...base, msg('3', at(2027, 1, 13, 9, 2), { ...ben, text: 'On my way' }), msg('4', at(2027, 1, 13, 9, 3), own)];
    expect(newMessageAnnouncement(base, endingWithOwn)).toBe('Ben Carter: On my way');
  });

  it('never announces own messages', () => {
    expect(newMessageAnnouncement(base, [...base, msg('3', at(2027, 1, 13, 9, 2), own)])).toBeNull();
  });

  it('ignores older messages loaded at the top, but not a new one at the end in the same update', () => {
    const older = [msg('0a', at(2027, 1, 12, 9, 0)), msg('0b', at(2027, 1, 12, 9, 1), ben)];
    expect(newMessageAnnouncement(base, [...older, ...base])).toBeNull();
    const both = [...older, ...base, msg('3', at(2027, 1, 13, 9, 2), { ...ben, text: 'Hi' })];
    expect(newMessageAnnouncement(base, both)).toBe('Ben Carter: Hi');
  });

  it('ignores changes to messages already shown, such as a receipt', () => {
    const next = [base[0] as ChatMessage, { ...(base[1] as ChatMessage), status: 'seen' as const }];
    expect(newMessageAnnouncement(base, next)).toBeNull();
  });

  it("finds the new message when the server replaces an own message's temporary id", () => {
    const previous = [...base, msg('tmp-1', at(2027, 1, 13, 9, 2), { ...own, status: 'sending' })];
    const next = [...base, msg('server-9', at(2027, 1, 13, 9, 2), { ...own, status: 'sent' }), msg('10', at(2027, 1, 13, 9, 3), { text: 'Thanks' })];
    expect(newMessageAnnouncement(previous, next)).toBe('Ada Lovelace: Thanks');
  });

  it('announces nothing when the list is replaced by another conversation', () => {
    const other = [msg('x', at(2027, 1, 13, 9, 0), ben), msg('y', at(2027, 1, 13, 9, 1), ben)];
    expect(newMessageAnnouncement(base, other)).toBeNull();
  });

  it('treats one message in an empty thread as new, and a whole page as a load', () => {
    expect(newMessageAnnouncement([], [msg('1', at(2027, 1, 13, 9, 0), { text: 'Hello' })])).toBe('Ada Lovelace: Hello');
    expect(newMessageAnnouncement([], base)).toBeNull();
  });

  it('puts the text on one line and cuts it at 100 characters, then "…"', () => {
    const announce = (text: string) => newMessageAnnouncement(base, [...base, msg('3', at(2027, 1, 13, 9, 2), { text })]);
    const long = 'word '.repeat(40).trim();
    expect(announce(long)).toBe(`Ada Lovelace: ${long.slice(0, ANNOUNCEMENT_MAX_LENGTH).trimEnd()}…`);
    const exact = 'a'.repeat(ANNOUNCEMENT_MAX_LENGTH);
    expect(announce(`${exact}\n`)).toBe(`Ada Lovelace: ${exact}`);
    expect(announce('Line one\n\nLine two')).toBe('Ada Lovelace: Line one Line two');
  });

  it('says what a new message’s attachments are', () => {
    const arrive = (overrides: Partial<ChatMessage>) => newMessageAnnouncement(base, [...base, msg('3', at(2027, 1, 13, 9, 2), { ...ben, ...overrides })]);
    expect(arrive({ text: '', attachmentSummary: 'Photo' })).toBe('Ben Carter: Photo');
    expect(arrive({ text: 'The plan', attachmentSummary: '2 files' })).toBe('Ben Carter: The plan. 2 files');
  });

  it('never cuts through an emoji', () => {
    const announce = (text: string) => newMessageAnnouncement(base, [...base, msg('3', at(2027, 1, 13, 9, 2), { text })]);
    expect(announce('😀'.repeat(ANNOUNCEMENT_MAX_LENGTH + 5))).toBe(`Ada Lovelace: ${'😀'.repeat(ANNOUNCEMENT_MAX_LENGTH)}…`);
    const family = '👨‍👩‍👧';
    expect(announce(`${'a'.repeat(99)}${family}b`)).toBe(`Ada Lovelace: ${'a'.repeat(99)}${family}…`);
  });
});

describe('cutText', () => {
  const family = '👨‍👩‍👧';
  const flag = '🇬🇧';

  it('counts user-perceived characters where the platform can tell them apart', () => {
    expect(cutText(`${'a'.repeat(99)}${family}b`, 100)).toBe(`${'a'.repeat(99)}${family}…`);
    expect(cutText('short', 100)).toBe('short');
  });

  it('without Intl.Segmenter (Hermes), still never cuts through a joined emoji, a skin tone or a flag', () => {
    expect(cutText(`${'a'.repeat(99)}${family}b`, 100, null)).toBe(`${'a'.repeat(99)}…`);
    expect(cutText(`${'a'.repeat(99)}👍🏽b`, 100, null)).toBe(`${'a'.repeat(99)}…`);
    expect(cutText(`${'a'.repeat(99)}${flag}b`, 100, null)).toBe(`${'a'.repeat(99)}…`);
    expect(cutText(`${'a'.repeat(98)}${flag}b`, 100, null)).toBe(`${'a'.repeat(98)}${flag}…`);
    expect(cutText('😀'.repeat(105), 100, null)).toBe(`${'😀'.repeat(100)}…`);
  });
});

describe('appendsOwnMessage', () => {
  const base = [msg('1', at(2027, 1, 13, 9, 0)), msg('2', at(2027, 1, 13, 9, 1), own)];

  it('is true when the person’s own message is added at the end, so the thread shows it', () => {
    expect(appendsOwnMessage(base, [...base, msg('3', at(2027, 1, 13, 9, 2), { ...own, status: 'sending' })])).toBe(true);
  });

  it('is false for other people’s messages, older messages, changes in place and the first render', () => {
    expect(appendsOwnMessage(base, [...base, msg('3', at(2027, 1, 13, 9, 2))])).toBe(false);
    expect(appendsOwnMessage(base, [msg('0', at(2027, 1, 12, 9, 0), own), ...base])).toBe(false);
    expect(appendsOwnMessage(base, [base[0] as ChatMessage, { ...(base[1] as ChatMessage), status: 'seen' }])).toBe(false);
    expect(appendsOwnMessage(null, base)).toBe(false);
  });
});

describe('bubbleColors', () => {
  it("puts other people's messages on gray-100 and own ones on the informative tint, both with body text", () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      expect(bubbleColors(c, false)).toEqual({ background: c.gray[100], text: c.bodyText });
      expect(bubbleColors(c, true)).toEqual({ background: c.informativeSubtleBackground, text: c.bodyText });
    }
  });

  it('keeps message text at least 4.5:1 against both bubbles in both schemes', () => {
    for (const scheme of schemes) {
      for (const isOwn of [false, true]) {
        const { background, text } = bubbleColors(colors[scheme], isOwn);
        expect(contrast(text, background), `${scheme}, ${isOwn ? 'own' : 'others'}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('sets the two bubbles apart from each other and from the thread background', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      const { background } = threadColors(c);
      expect(new Set([background, bubbleColors(c, false).background, bubbleColors(c, true).background]).size).toBe(3);
    }
  });
});

describe('threadColors', () => {
  it('keeps times, receipts, day labels and "Not sent" at least 4.5:1 against the thread in both schemes', () => {
    for (const scheme of schemes) {
      const { background, meta, failed } = threadColors(colors[scheme]);
      expect(contrast(meta, background), scheme).toBeGreaterThanOrEqual(4.5);
      expect(contrast(failed, background), scheme).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('leaves the accent to the Send button: nothing in the thread uses a high-emphasis accent colour', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      const used = [...Object.values(threadColors(c)), ...Object.values(bubbleColors(c, true)), ...Object.values(bubbleColors(c, false))];
      for (const accent of [c.accentBackground, c.accentContent, c.accentVisual]) expect(used).not.toContain(accent);
    }
  });
});

describe('isNearEnd', () => {
  const metrics = (offset: number, content = 2000, viewport = 600) => ({
    contentOffset: { y: offset },
    contentSize: { height: content },
    layoutMeasurement: { height: viewport },
  });

  it('is true at the latest message and within the threshold of it', () => {
    expect(isNearEnd(metrics(1400))).toBe(true);
    expect(isNearEnd(metrics(1400 - 40))).toBe(true);
  });

  it('is false once the person has scrolled up', () => {
    expect(isNearEnd(metrics(1000))).toBe(false);
  });

  it('is true when everything fits on screen', () => {
    expect(isNearEnd(metrics(0, 400, 600))).toBe(true);
  });
});

describe('shouldLoadOlder', () => {
  const ready = { hasOlder: true, isLoadingOlder: false, hasScrolled: true, fitsViewport: false };

  it('loads older messages once the person has scrolled to the top', () => {
    expect(shouldLoadOlder(ready)).toBe(true);
  });

  it('waits while a page is loading, and stops when there is nothing older', () => {
    expect(shouldLoadOlder({ ...ready, isLoadingOlder: true })).toBe(false);
    expect(shouldLoadOlder({ ...ready, hasOlder: false })).toBe(false);
  });

  it('ignores the top before the thread has jumped to the latest message, unless the messages fit on screen', () => {
    expect(shouldLoadOlder({ ...ready, hasScrolled: false })).toBe(false);
    expect(shouldLoadOlder({ ...ready, hasScrolled: false, fitsViewport: true })).toBe(true);
  });
});

describe('startLine', () => {
  const note = 'You can read messages sent since you joined';

  it('shows the thread’s first line once no older messages remain', () => {
    expect(startLine(note, false)).toBe(note);
  });

  it('waits for the oldest message while older ones remain', () => {
    expect(startLine(note, true)).toBeNull();
  });

  it('shows nothing without a line, or with an empty one', () => {
    expect(startLine(undefined, false)).toBeNull();
    expect(startLine('', false)).toBeNull();
  });
});

describe('showsNewMessages', () => {
  const ada = (id: string, sentAt: string) => msg(id, sentAt, { authorId: 'ada', authorName: 'Ada Lovelace', isOwn: false });
  const mine = (id: string, sentAt: string) => msg(id, sentAt, { authorId: 'me', authorName: 'Maya Lindqvist', isOwn: true });
  const before = [ada('1', '2027-01-01T10:00:00Z')];

  it('shows when someone else\'s message arrives while the reader has scrolled up', () => {
    expect(showsNewMessages(false, before, [...before, ada('2', '2027-01-01T10:01:00Z')], false)).toBe(true);
  });

  it('stays hidden while the reader is at the latest message, which they can see arrive', () => {
    expect(showsNewMessages(false, before, [...before, ada('2', '2027-01-01T10:01:00Z')], true)).toBe(false);
  });

  it('isn\'t shown for the reader\'s own messages', () => {
    expect(showsNewMessages(false, before, [...before, mine('2', '2027-01-01T10:01:00Z')], false)).toBe(false);
  });

  it('isn\'t shown for older messages loaded at the top, or on the first render', () => {
    expect(showsNewMessages(false, before, [ada('0', '2027-01-01T09:00:00Z'), ...before], false)).toBe(false);
    expect(showsNewMessages(false, null, before, false)).toBe(false);
  });

  it('stays until the reader is back at the latest message', () => {
    expect(showsNewMessages(true, before, before, false)).toBe(true);
    expect(showsNewMessages(true, before, before, true)).toBe(false);
  });
});

describe('messageAvatar', () => {
  it('gives the author’s initials their own colour, through their account id', () => {
    expect(messageAvatar({ authorId: 'u-ada', authorName: 'Ada Lovelace' })).toEqual({ name: 'Ada Lovelace', id: 'u-ada', photo: null });
  });

  it('draws the author’s photo over their initials when the message carries it', () => {
    const photo = { uri: 'https://beacon.example.com/api/v1/media/m1/thumb', headers: { Authorization: 'Bearer t' } };
    expect(messageAvatar({ authorId: 'u-ada', authorName: 'Ada Lovelace', authorPhoto: photo })).toEqual({ name: 'Ada Lovelace', id: 'u-ada', photo });
    expect(messageAvatar({ authorId: 'u-ada', authorName: 'Ada Lovelace', authorPhoto: null }).photo).toBeNull();
  });
});

describe('edits, quotes and reactions', () => {
  const sent = at(2027, 1, 5, 14, 5);
  const like: ChatReaction = { type: 'like', emoji: '👍', label: 'Like', count: 3, isMine: true };
  const love: ChatReaction = { type: 'love', emoji: '❤️', label: 'Love', count: 1, isMine: false };
  const visible: ChatMessageQuote = { state: 'visible', targetId: '0', authorName: 'Ben Carter', text: 'see you at 3' };

  describe('quoteContent', () => {
    it('shows who wrote the quoted message and what it said, with what its attachments are', () => {
      expect(quoteContent(visible)).toEqual({ title: 'Ben Carter', text: 'see you at 3' });
      expect(quoteContent({ ...visible, attachmentSummary: 'Photo' })).toEqual({ title: 'Ben Carter', text: 'see you at 3. Photo' });
      expect(quoteContent({ ...visible, text: undefined, attachmentSummary: '2 attachments' })).toEqual({ title: 'Ben Carter', text: '2 attachments' });
      expect(quoteContent({ ...visible, text: undefined })).toEqual({ title: 'Ben Carter', text: null });
    });

    it('says a deleted one was deleted, and names nothing of an earlier one', () => {
      expect(quoteContent({ state: 'deleted', targetId: '0', authorName: 'Ben Carter' })).toEqual({ title: 'Ben Carter', text: 'Message deleted' });
      expect(quoteContent({ state: 'unavailable' })).toEqual({ title: 'Earlier message', text: null });
      // Whatever an unavailable quote carries, none of it shows.
      expect(quoteContent({ state: 'unavailable', authorName: 'Ben Carter', text: 'secret' })).toEqual({ title: 'Earlier message', text: null });
    });
  });

  describe('quoteLabel', () => {
    it('reads who the reply answers, and what they said', () => {
      expect(quoteLabel(visible)).toBe('replying to Ben Carter, ‘see you at 3’');
      expect(quoteLabel({ ...visible, text: undefined })).toBe('replying to Ben Carter');
      expect(quoteLabel({ state: 'deleted', targetId: '0', authorName: 'Ben Carter' })).toBe('replying to Ben Carter, message deleted');
      expect(quoteLabel({ state: 'unavailable' })).toBe('replying to an earlier message');
    });
  });

  describe('reactions', () => {
    it('show each chip’s emoji and count, and read its name, how many and whether you’re one', () => {
      expect(reactionChipText(like)).toBe('👍 3');
      expect(reactionChipLabel(like)).toBe('Like, 3 people, including you');
      expect(reactionChipLabel(love)).toBe('Love, 1 person');
      expect(reactionChipLabel({ ...love, count: 2 })).toBe('Love, 2 people');
      expect(reactionChipLabel({ ...love, isMine: true })).toBe('Love, you');
      expect(reactionChipLabel({ ...like, count: 1200, isMine: false })).toBe('Like, 1,200 people');
    });

    it('sum up for the message’s label, or say nothing without any', () => {
      expect(reactionsLabel([like])).toBe('Reactions: Like 3, including you');
      expect(reactionsLabel([like, love])).toBe('Reactions: Like 3, including you; Love 1');
      expect(reactionsLabel([])).toBeNull();
      expect(reactionsLabel([{ ...love, count: 0 }])).toBeNull();
    });
  });

  describe('messageLabel', () => {
    it('reads everything in order: who, when, edited, the quote, the text, the attachments, the reactions', () => {
      const message = msg('1', sent, { text: 'sounds good', editedAt: at(2027, 1, 5, 14, 9), quote: visible, attachmentSummary: '2 attachments', reactions: [like] });
      expect(messageLabel(message)).toBe('Ada Lovelace, 14:05, edited, replying to Ben Carter, ‘see you at 3’: sounds good. 2 attachments. Reactions: Like 3, including you');
    });

    it('reads the same as before for a message with none of them', () => {
      expect(messageLabel(msg('1', sent, { text: 'Lunch?', editedAt: null, quote: null, reactions: [] }))).toBe('Ada Lovelace, 14:05: Lunch?');
    });

    it('keeps "Not sent" last on the reader’s own failed reply', () => {
      expect(messageLabel(msg('1', sent, { ...own, text: 'Yes!', quote: { state: 'unavailable' }, status: 'failed' }))).toBe(
        'You, 14:05, replying to an earlier message: Yes!, Not sent',
      );
    });
  });

  describe('isEdited', () => {
    it('is true once the message was edited', () => {
      expect(isEdited(msg('1', sent, { editedAt: at(2027, 1, 5, 14, 6) }))).toBe(true);
      expect(isEdited(msg('1', sent, { editedAt: null }))).toBe(false);
      expect(isEdited(msg('1', sent))).toBe(false);
    });
  });

  describe('messageActionItems', () => {
    const every = { reply: true, react: true, edit: true, delete: true, copy: true, report: true };
    const allowed = { canReply: true, canReact: true, canEdit: true, canDelete: true, canReport: true };

    it('offers Reply, React, Edit, Delete, Copy text, then Report last, as the message allows', () => {
      expect(messageActionItems(msg('1', sent), allowed, every).map((item) => item.label)).toEqual(['Reply', 'React', 'Edit', 'Delete', 'Copy text', 'Report']);
      const theirs = { canReply: true, canReact: true, canEdit: false, canDelete: false, canReport: true };
      expect(messageActionItems(msg('1', sent), theirs, every).map((item) => item.key)).toEqual(['reply', 'react', 'copy', 'report']);
    });

    it('marks Delete destructive, saying it asks first', () => {
      const remove = messageActionItems(msg('1', sent), allowed, every).find((item) => item.key === 'delete');
      expect(remove).toMatchObject({ destructive: true, hint: 'Asks you to confirm first' });
    });

    it('offers only what the app handles, and Report only when the message may be reported', () => {
      const some = { reply: true, react: false, edit: false, delete: true, copy: false, report: true };
      expect(messageActionItems(msg('1', sent), allowed, some).map((item) => item.key)).toEqual(['reply', 'delete', 'report']);
      expect(messageActionItems(msg('1', sent), { ...allowed, canReport: undefined }, every).map((item) => item.key)).not.toContain('report');
    });

    it('offers Copy text only when there’s text, and nothing at all on a tombstone', () => {
      expect(messageActionItems(msg('1', sent, { text: '  ', attachmentSummary: 'Photo' }), allowed, every).map((item) => item.key)).not.toContain('copy');
      expect(messageActionItems(msg('1', sent, { text: '', deletedAt: sent }), allowed, every)).toEqual([]);
    });
  });

  describe('messageActionsTitle', () => {
    it('names whose message the actions are about', () => {
      expect(messageActionsTitle(msg('1', sent))).toBe('Message from Ada Lovelace');
      expect(messageActionsTitle(msg('1', sent, own))).toBe('Your message');
    });
  });

  describe('sheetMessageGone', () => {
    it('closes the actions sheet once its message is deleted or removed, so Copy text can’t copy nothing', () => {
      const open = msg('1', sent);
      expect(sheetMessageGone(open, [msg('1', sent, { text: '', deletedAt: sent })])).toBe(true);
      expect(sheetMessageGone(open, [msg('1', sent, { text: '', removedByModerator: true })])).toBe(true);
    });

    it('closes it once the message isn’t in the thread any more (a message on its way has the server’s id once sent)', () => {
      expect(sheetMessageGone(msg('local-1', sent, { ...own, status: 'sending' }), [msg('2', sent)])).toBe(true);
      expect(sheetMessageGone(msg('1', sent), [])).toBe(true);
    });

    it('keeps it open while the message is there, edited or reacted to since', () => {
      const open = msg('1', sent);
      expect(sheetMessageGone(open, [msg('0', sent), open])).toBe(false);
      expect(sheetMessageGone(open, [msg('1', sent, { text: 'Fixed', editedAt: sent })])).toBe(false);
    });
  });
});

describe('quoteColors', () => {
  it('draws a quote in both bubbles with a neutral rule and readable words, never a colour of its own', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      const quote = quoteColors(c);
      expect(quote).toEqual({ rule: c.gray[600], title: c.bodyText, text: c.neutralSubduedContent });
      for (const isOwn of [false, true]) {
        const { background } = bubbleColors(c, isOwn);
        expect(contrast(quote.text, background), `${scheme} ${isOwn}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(quote.title, background), `${scheme} ${isOwn}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(quote.rule, background), `${scheme} ${isOwn}`).toBeGreaterThanOrEqual(3);
      }
    }
  });
});

describe('quoteFocusStep', () => {
  const requestedAt = 10_000;
  const ready = { requestedAt, lastScrollAt: null, viewable: true, mounted: true };

  it('moves focus once the quoted message is drawn and on screen, and the scroll has settled', () => {
    expect(quoteFocusStep({ ...ready, now: requestedAt + QUOTE_FOCUS_SETTLE_MS })).toBe('focus');
    expect(quoteFocusStep({ ...ready, lastScrollAt: requestedAt + 400, now: requestedAt + 400 + QUOTE_FOCUS_SETTLE_MS })).toBe('focus');
  });

  it('waits while the list is still scrolling there, even with the message on screen', () => {
    // Not a fixed delay: a scroll that's still moving holds focus back.
    expect(quoteFocusStep({ ...ready, now: requestedAt + 100 })).toBe('wait');
    expect(quoteFocusStep({ ...ready, lastScrollAt: requestedAt + 900, now: requestedAt + 1_000 })).toBe('wait');
  });

  it('waits for a message that isn’t drawn yet, or not on screen yet (the fallback scroll goes near it first)', () => {
    expect(quoteFocusStep({ ...ready, mounted: false, now: requestedAt + 1_000 })).toBe('wait');
    expect(quoteFocusStep({ ...ready, viewable: false, now: requestedAt + 1_000 })).toBe('wait');
  });

  it('gives up once it has waited too long, rather than move focus later out of the blue', () => {
    expect(quoteFocusStep({ ...ready, viewable: false, now: requestedAt + QUOTE_FOCUS_TIMEOUT_MS })).toBe('give-up');
    expect(quoteFocusStep({ ...ready, mounted: false, now: requestedAt + QUOTE_FOCUS_TIMEOUT_MS + 1 })).toBe('give-up');
  });
});
