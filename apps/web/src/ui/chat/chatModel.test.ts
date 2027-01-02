import {describe, expect, it} from 'vitest';
import {
  announcementFor,
  type ChatMessage,
  charactersLeftText,
  composerKeyAction,
  dayLabel,
  firstUnreadMessageId,
  formatMessageTime,
  groupMessages,
  isNearBottom,
  isTombstone,
  keepPlaceScrollTop,
  lastOwnMessageId,
  messageLabel,
  messagesChange,
  openingScrollTop,
  pastedFiles,
  quoteContent,
  quoteLabel,
  reactionChipLabel,
  reactionChips,
  receiptFor,
  replyingToText,
  scrollDecision,
  shortenForAnnouncement,
  shouldLoadOlder,
  shouldSignalTyping,
  spokenContent,
  threadDays,
  tombstoneText,
  typingText
} from './chatModel';

// Local times, so calendar days are the reader's whatever the machine's time zone.
const at = (day: number, hour: number, minute: number, second = 0) =>
  new Date(2027, 0, day, hour, minute, second).toISOString();

// Friday 8 January 2027, midday.
const now = new Date(2027, 0, 8, 12, 0).getTime();

let nextId = 0;
function message(overrides: Partial<ChatMessage> = {}): ChatMessage {
  nextId += 1;
  return {
    id: `m${nextId}`,
    authorId: 'ada',
    authorName: 'Ada Lovelace',
    text: `Message ${nextId}`,
    sentAt: at(8, 10, 0),
    isOwn: false,
    ...overrides
  };
}

const ada = (sentAt: string, overrides: Partial<ChatMessage> = {}) =>
  message({sentAt, ...overrides});
const ben = (sentAt: string, overrides: Partial<ChatMessage> = {}) =>
  message({authorId: 'ben', authorName: 'Ben Carter', sentAt, ...overrides});
const mine = (sentAt: string, overrides: Partial<ChatMessage> = {}) =>
  message({authorId: 'me', authorName: 'Maya Lindqvist', isOwn: true, sentAt, ...overrides});

const ids = (messages: readonly ChatMessage[]) => messages.map(m => m.id);

describe('groupMessages', () => {
  it('groups consecutive messages by the same person within five minutes of each other', () => {
    const a = ada(at(8, 10, 0));
    const b = ada(at(8, 10, 3));
    const c = ada(at(8, 10, 7));

    const groups = groupMessages([a, b, c]);

    expect(groups).toHaveLength(1);
    expect(ids(groups[0]!.messages)).toEqual([a.id, b.id, c.id]);
    expect(groups[0]).toMatchObject({authorId: 'ada', authorName: 'Ada Lovelace', isOwn: false});
    expect(groups[0]!.sentAt).toBe(a.sentAt);
  });

  it('counts exactly five minutes as within, and a second more as a new group', () => {
    const a = ada(at(8, 10, 0));
    const b = ada(at(8, 10, 5));
    const c = ada(at(8, 10, 10, 1));

    expect(groupMessages([a, b, c]).map(group => ids(group.messages))).toEqual([
      [a.id, b.id],
      [c.id]
    ]);
  });

  it('starts a new group when someone else writes in between', () => {
    const a = ada(at(8, 10, 0));
    const b = ben(at(8, 10, 1));
    const c = ada(at(8, 10, 2));

    expect(groupMessages([a, b, c])).toHaveLength(3);
  });

  it('starts a new group on a new local day, however close the times', () => {
    const a = ada(at(7, 23, 58));
    const b = ada(at(8, 0, 1));

    expect(groupMessages([a, b])).toHaveLength(2);
  });

  it('starts a new group when a message is earlier than the one before it', () => {
    const a = ada(at(8, 10, 5));
    const b = ada(at(8, 10, 4));

    expect(groupMessages([a, b])).toHaveLength(2);
  });

  it('groups the reader’s own messages the same way', () => {
    const groups = groupMessages([mine(at(8, 9, 0)), mine(at(8, 9, 1))]);

    expect(groups).toHaveLength(1);
    expect(groups[0]!.isOwn).toBe(true);
  });

  it('gives no groups for no messages', () => {
    expect(groupMessages([])).toEqual([]);
  });
});

describe('threadDays', () => {
  it('splits groups by local day, each day keyed and dated by its first message', () => {
    const a = ada(at(7, 18, 0));
    const b = ben(at(7, 18, 1));
    const c = ada(at(8, 9, 0));

    const days = threadDays([a, b, c]);

    expect(days.map(day => day.groups.map(group => ids(group.messages)))).toEqual([
      [[a.id], [b.id]],
      [[c.id]]
    ]);
    expect(days.map(day => day.sentAt)).toEqual([a.sentAt, c.sentAt]);
    expect(new Set(days.map(day => day.key)).size).toBe(2);
  });
});

describe('firstUnreadMessageId', () => {
  const read = ada(at(8, 9, 0));
  const own = mine(at(8, 9, 1));
  const reply = ben(at(8, 9, 2));

  it('is the first message from someone else after the last one read', () => {
    expect(firstUnreadMessageId([read, own, reply], read.id)).toBe(reply.id);
  });

  it('is nothing when nobody else wrote after it', () => {
    expect(firstUnreadMessageId([read, own], read.id)).toBeUndefined();
    expect(firstUnreadMessageId([own, read], read.id)).toBeUndefined();
  });

  it('is nothing without a last read message, or when it isn’t loaded (older, or deleted)', () => {
    expect(firstUnreadMessageId([read, reply], undefined)).toBeUndefined();
    expect(firstUnreadMessageId([read, reply], 'elsewhere')).toBeUndefined();
  });
});

describe('threadDays with an unread line', () => {
  it('starts a group at the first unread message, marked, so its author shows again', () => {
    const a = ada(at(8, 10, 0));
    const b = ada(at(8, 10, 1));
    const c = ada(at(8, 10, 2));

    const [day] = threadDays([a, b, c], b.id);

    expect(day!.groups.map(group => ids(group.messages))).toEqual([[a.id], [b.id, c.id]]);
    expect(day!.groups.map(group => group.startsUnread)).toEqual([false, true]);
  });

  it('marks nothing without one', () => {
    const [day] = threadDays([ada(at(8, 10, 0)), ben(at(8, 10, 1))]);
    expect(day!.groups.every(group => !group.startsUnread)).toBe(true);
  });
});

describe('openingScrollTop', () => {
  it('opens with the unread line just below the top of the view', () => {
    expect(openingScrollTop(900, {scrollHeight: 2000, clientHeight: 500})).toBe(888);
  });

  it('opens at the latest message when everything from the line down fits', () => {
    expect(openingScrollTop(1800, {scrollHeight: 2000, clientHeight: 500})).toBe(1500);
  });

  it('never scrolls above the top', () => {
    expect(openingScrollTop(4, {scrollHeight: 2000, clientHeight: 500})).toBe(0);
  });
});

describe('dayLabel', () => {
  it('says "Today" and "Yesterday" by calendar day, not by hours ago', () => {
    expect(dayLabel(at(8, 0, 0), now)).toBe('Today');
    expect(dayLabel(at(7, 23, 59), now)).toBe('Yesterday');
    expect(dayLabel(at(7, 0, 0), now)).toBe('Yesterday');
  });

  it('names the weekday from two to six days ago', () => {
    expect(dayLabel(at(6, 9, 0), now)).toBe('Wednesday');
    expect(dayLabel(at(2, 9, 0), now)).toBe('Saturday');
  });

  it('gives the date from a week ago', () => {
    expect(dayLabel(at(1, 9, 0), now)).toBe('1 Jan 2027');
    expect(dayLabel(new Date(2026, 11, 5, 9, 0).toISOString(), now)).toBe('5 Dec 2026');
  });

  it('counts a day that hasn’t come yet (a clock running slow) as today', () => {
    expect(dayLabel(at(9, 0, 1), now)).toBe('Today');
  });
});

describe('formatMessageTime', () => {
  it('gives the local time of day on the 24-hour clock', () => {
    expect(formatMessageTime(at(8, 14, 5))).toBe('14:05');
    expect(formatMessageTime(at(8, 9, 30))).toBe('09:30');
    expect(formatMessageTime(at(8, 0, 0))).toBe('00:00');
  });
});

describe('typingText', () => {
  it('names one or two people, and says "several" for more', () => {
    expect(typingText(['Ada Lovelace'])).toBe('Ada Lovelace is typing…');
    expect(typingText(['Ada Lovelace', 'Ben Carter'])).toBe(
      'Ada Lovelace and Ben Carter are typing…'
    );
    expect(typingText(['Ada Lovelace', 'Ben Carter', 'Cy Young'])).toBe(
      'Several people are typing…'
    );
  });

  it('says nothing when nobody is typing', () => {
    expect(typingText([])).toBeNull();
  });
});

describe('receipts', () => {
  it('go only under the last of the reader’s own messages', () => {
    const first = mine(at(8, 9, 0), {status: 'seen'});
    const reply = ada(at(8, 9, 1));
    const last = mine(at(8, 9, 2), {status: 'sent'});
    const after = ada(at(8, 9, 3));
    const lastOwn = lastOwnMessageId([first, reply, last, after]);

    expect(lastOwn).toBe(last.id);
    expect(receiptFor(first, lastOwn)).toBeNull();
    expect(receiptFor(reply, lastOwn)).toBeNull();
    expect(receiptFor(last, lastOwn)).toEqual({label: 'Sent', canRetry: false});
    expect(receiptFor(after, lastOwn)).toBeNull();
  });

  it('say "Sending…", "Sent" or "Seen"', () => {
    const receipt = (status: ChatMessage['status']) => {
      const own = mine(at(8, 9, 0), {status});
      return receiptFor(own, own.id);
    };
    expect(receipt('sending')).toEqual({label: 'Sending…', canRetry: false});
    expect(receipt('sent')).toEqual({label: 'Sent', canRetry: false});
    expect(receipt('seen')).toEqual({label: 'Seen', canRetry: false});
    expect(receipt(undefined)).toBeNull();
  });

  it('say "Not sent", with a retry, on every failed message, last or not', () => {
    const failed = mine(at(8, 9, 0), {status: 'failed'});
    const last = mine(at(8, 9, 1), {status: 'sending'});
    const lastOwn = lastOwnMessageId([failed, last]);

    expect(receiptFor(failed, lastOwn)).toEqual({label: 'Not sent', canRetry: true});
    expect(receiptFor(last, lastOwn)).toEqual({label: 'Sending…', canRetry: false});
  });

  it('there is no last own message when the reader hasn’t written', () => {
    expect(lastOwnMessageId([ada(at(8, 9, 0))])).toBeNull();
  });
});

describe('messageLabel', () => {
  it('says who wrote it, when, and what it says', () => {
    expect(messageLabel(ada(at(8, 14, 5), {text: 'Lunch?'}))).toBe('Ada Lovelace, 14:05: Lunch?');
  });

  it('says "You" for the reader’s own, and "Not sent" when it failed', () => {
    expect(messageLabel(mine(at(8, 14, 5), {text: 'Yes', status: 'seen'}))).toBe(
      'You, 14:05: Yes'
    );
    expect(messageLabel(mine(at(8, 14, 5), {text: 'Yes', status: 'failed'}))).toBe(
      'You, 14:05: Yes, Not sent'
    );
  });

  it('says what its attachments come to, after its text or instead of it', () => {
    expect(messageLabel(ada(at(8, 14, 5), {text: '', attachmentSummary: '2 photos'}))).toBe(
      'Ada Lovelace, 14:05: 2 photos'
    );
    const captioned = ada(at(8, 14, 5), {text: 'Sounds good', attachmentSummary: 'File'});
    expect(messageLabel(captioned)).toBe('Ada Lovelace, 14:05: Sounds good. File');
    const failed = mine(at(8, 14, 5), {text: '', attachmentSummary: 'File', status: 'failed'});
    expect(messageLabel(failed)).toBe('You, 14:05: File, Not sent');
  });
});

describe('tombstones', () => {
  const removed = {deletedAt: at(8, 15, 0), removedByModerator: true, text: ''};
  const deleted = {deletedAt: at(8, 15, 0), removedByModerator: false, text: ''};

  it('say "Removed by a moderator" for a moderator’s removal', () => {
    expect(tombstoneText(removed)).toBe('Removed by a moderator');
    expect(tombstoneText({removedByModerator: true})).toBe('Removed by a moderator');
    expect(isTombstone(removed)).toBe(true);
  });

  it('say "This message was deleted" for the author’s own deletion', () => {
    expect(tombstoneText(deleted)).toBe('This message was deleted');
    expect(isTombstone(deleted)).toBe(true);
  });

  it('are nothing for a message that’s there', () => {
    expect(tombstoneText({})).toBeNull();
    expect(tombstoneText({deletedAt: null, removedByModerator: false})).toBeNull();
    expect(isTombstone(ada(at(8, 9, 0)))).toBe(false);
  });

  it('read as who wrote it, when, and what the tombstone says', () => {
    expect(messageLabel(ada(at(8, 14, 5), removed))).toBe(
      'Ada Lovelace, 14:05: Removed by a moderator'
    );
    expect(messageLabel(mine(at(8, 14, 5), {...deleted, status: 'sent'}))).toBe(
      'You, 14:05: You deleted this message'
    );
  });

  it('keep their place in their group', () => {
    const first = ada(at(8, 9, 0));
    const gone = ada(at(8, 9, 1), removed);
    const last = ada(at(8, 9, 2));

    expect(groupMessages([first, gone, last]).map(group => ids(group.messages))).toEqual([
      [first.id, gone.id, last.id]
    ]);
  });

  it('have no receipt, even as the reader’s last message', () => {
    const own = mine(at(8, 9, 0), {...removed, status: 'sent'});

    expect(receiptFor(own, lastOwnMessageId([own]))).toBeNull();
  });

  it('aren’t counted as unread: the line goes before the next message there is to read', () => {
    const read = mine(at(8, 9, 0));
    const gone = ada(at(8, 9, 1), removed);
    const next = ada(at(8, 9, 2));

    expect(firstUnreadMessageId([read, gone, next], read.id)).toBe(next.id);
    expect(firstUnreadMessageId([read, gone], read.id)).toBeUndefined();
  });

  it('aren’t announced', () => {
    const a = ada(at(8, 9, 0));
    const b = ben(at(8, 9, 1), {text: 'Hi'});

    expect(announcementFor(messagesChange([a], [a, ben(at(8, 9, 1), removed)]))).toBeNull();
    expect(announcementFor(messagesChange([a], [a, b, ada(at(8, 9, 2), removed)]))).toBe(
      'Ben Carter: Hi'
    );
  });
});

describe('messagesChange', () => {
  const a = ada(at(8, 9, 0));
  const b = ben(at(8, 9, 1));
  const c = ada(at(8, 9, 2));
  const d = ben(at(8, 9, 3));

  it('finds messages appended at the end', () => {
    expect(messagesChange([a, b], [a, b, c, d])).toEqual({
      appended: [c, d],
      prepended: false,
      replaced: false
    });
  });

  it('finds older messages loaded at the top, which aren’t appended', () => {
    expect(messagesChange([c, d], [a, b, c, d])).toEqual({
      appended: [],
      prepended: true,
      replaced: false
    });
  });

  it('sees a message that changed in place (a receipt, say) as no change in the list', () => {
    const sending = mine(at(8, 9, 4), {status: 'sending'});
    const sent = {...sending, status: 'sent' as const};

    expect(messagesChange([a, sending], [a, sent])).toEqual({
      appended: [],
      prepended: false,
      replaced: false
    });
  });

  it('counts what comes after the last message it knew, past one that was swapped', () => {
    const pending = mine(at(8, 9, 4), {id: 'local-1', status: 'sending'});
    const confirmed = mine(at(8, 9, 4), {id: 'm-confirmed', status: 'sent'});

    expect(messagesChange([a, pending], [a, confirmed, d]).appended).toEqual([confirmed, d]);
  });

  it('treats a list with none of the messages it had as replaced', () => {
    expect(messagesChange([a, b], [c, d])).toEqual({
      appended: [],
      prepended: false,
      replaced: true
    });
  });

  it('treats everything as appended to an empty thread', () => {
    expect(messagesChange([], [a, b]).appended).toEqual([a, b]);
  });
});

describe('announcementFor', () => {
  it('says the newest appended message from someone else', () => {
    const change = messagesChange(
      [],
      [ada(at(8, 9, 0), {text: 'Hello'}), ben(at(8, 9, 1), {text: 'Hi all'})]
    );

    expect(announcementFor(change)).toBe('Ben Carter: Hi all');
  });

  it('says nothing for the reader’s own messages or older ones loaded at the top', () => {
    const a = ada(at(8, 9, 0));
    const b = ben(at(8, 9, 1));

    expect(announcementFor(messagesChange([a], [a, mine(at(8, 9, 2))]))).toBeNull();
    expect(announcementFor(messagesChange([b], [a, b]))).toBeNull();
    expect(announcementFor(messagesChange([a], [b]))).toBeNull();
  });

  it('says what the attachments of a message come to', () => {
    const change = messagesChange([], [ada(at(8, 9, 0), {text: '', attachmentSummary: 'Photo'})]);

    expect(announcementFor(change)).toBe('Ada Lovelace: Photo');
  });

  it('skips the reader’s own message to say the one from someone else before it', () => {
    const a = ada(at(8, 9, 0));
    const change = messagesChange([a], [a, ben(at(8, 9, 1), {text: 'Hi'}), mine(at(8, 9, 2))]);

    expect(announcementFor(change)).toBe('Ben Carter: Hi');
  });
});

describe('shortenForAnnouncement', () => {
  it('keeps short text as it is, on one line', () => {
    expect(shortenForAnnouncement('See you\n\nat  ten')).toBe('See you at ten');
  });

  it('cuts text at 100 characters and adds an ellipsis', () => {
    const long = `${'a'.repeat(99)} ${'b'.repeat(50)}`;

    expect(shortenForAnnouncement(long)).toBe(`${'a'.repeat(99)}…`);
    expect(shortenForAnnouncement('c'.repeat(100))).toBe('c'.repeat(100));
    expect(shortenForAnnouncement('c'.repeat(101))).toBe(`${'c'.repeat(100)}…`);
  });

  it('never cuts an emoji in half', () => {
    const emoji = `${'d'.repeat(99)}🎉🎉`;

    expect(shortenForAnnouncement(emoji)).toBe(`${'d'.repeat(99)}🎉…`);
  });
});

describe('scrolling', () => {
  const metrics = (scrollTop: number, scrollHeight = 2000, clientHeight = 500) => ({
    scrollTop,
    scrollHeight,
    clientHeight
  });

  it('counts the reader as at the bottom within a few pixels of it', () => {
    expect(isNearBottom(metrics(1500))).toBe(true);
    expect(isNearBottom(metrics(1470))).toBe(true);
    expect(isNearBottom(metrics(1400))).toBe(false);
    // Shorter than the view: always at the bottom.
    expect(isNearBottom(metrics(0, 300, 500))).toBe(true);
  });

  it('asks for older messages near the top', () => {
    expect(shouldLoadOlder(metrics(0))).toBe(true);
    expect(shouldLoadOlder(metrics(200))).toBe(true);
    expect(shouldLoadOlder(metrics(201))).toBe(false);
  });

  it('keeps the reader’s place when older messages push the content down', () => {
    expect(keepPlaceScrollTop({scrollTop: 40, scrollHeight: 2000}, 2600)).toBe(640);
  });

  const a = ada(at(8, 9, 0));
  const b = ben(at(8, 9, 1));

  it('starts at the bottom, and goes back there when the list is replaced', () => {
    expect(scrollDecision(null, false)).toEqual({scroll: 'to-bottom', newMessagesBelow: false});
    expect(scrollDecision(messagesChange([a], [b]), false)).toEqual({
      scroll: 'to-bottom',
      newMessagesBelow: false
    });
  });

  it('stays pinned to the bottom for new messages when the reader was there', () => {
    expect(scrollDecision(messagesChange([a], [a, b]), true)).toEqual({
      scroll: 'to-bottom',
      newMessagesBelow: false
    });
  });

  it('leaves a reader who scrolled up where they are, and says new messages are below', () => {
    expect(scrollDecision(messagesChange([a], [a, b]), false)).toEqual({
      scroll: 'stay',
      newMessagesBelow: true
    });
  });

  it('goes to the bottom for the reader’s own new message, wherever they were', () => {
    expect(scrollDecision(messagesChange([a], [a, mine(at(8, 9, 2))]), false)).toEqual({
      scroll: 'to-bottom',
      newMessagesBelow: false
    });
  });

  it('keeps the reader’s place when older messages arrive', () => {
    expect(scrollDecision(messagesChange([b], [a, b]), false)).toEqual({
      scroll: 'keep-place',
      newMessagesBelow: false
    });
    expect(scrollDecision(messagesChange([b], [a, b]), true)).toEqual({
      scroll: 'keep-place',
      newMessagesBelow: false
    });
  });

  it('stays put when only a message changed in place, or pinned if the reader was there', () => {
    const sending = mine(at(8, 9, 2), {status: 'sending'});
    const change = messagesChange([a, sending], [a, {...sending, status: 'failed'}]);

    expect(scrollDecision(change, false)).toEqual({scroll: 'stay', newMessagesBelow: false});
    // "Not sent" and its button make the last message taller: the reader still sees them.
    expect(scrollDecision(change, true)).toEqual({scroll: 'to-bottom', newMessagesBelow: false});
  });
});

describe('composer', () => {
  const key = (overrides: Partial<Parameters<typeof composerKeyAction>[0]> = {}) => ({
    key: 'Enter',
    shiftKey: false,
    isComposing: false,
    ...overrides
  });

  it('sends on Enter and leaves Shift+Enter to add a line', () => {
    expect(composerKeyAction(key(), false)).toBe('send');
    expect(composerKeyAction(key({shiftKey: true}), false)).toBeNull();
    expect(composerKeyAction(key({key: 'a'}), false)).toBeNull();
  });

  it('leaves Enter to add a line on a touch screen, where only the button sends', () => {
    expect(composerKeyAction(key(), true)).toBeNull();
  });

  it('leaves Enter to an input method that is composing a word', () => {
    expect(composerKeyAction(key({isComposing: true}), false)).toBeNull();
  });

  it('signals typing at most once every three seconds', () => {
    expect(shouldSignalTyping(null, 10_000)).toBe(true);
    expect(shouldSignalTyping(10_000, 12_999)).toBe(false);
    expect(shouldSignalTyping(10_000, 13_000)).toBe(true);
  });

  it('counts the characters left only in the last tenth of the limit', () => {
    expect(charactersLeftText(899, 1000)).toBeNull();
    expect(charactersLeftText(900, 1000)).toBe('100 characters left');
    expect(charactersLeftText(999, 1000)).toBe('1 character left');
    expect(charactersLeftText(1000, 1000)).toBe('0 characters left');
    expect(charactersLeftText(5000, undefined)).toBeNull();
  });
});

describe('pastedFiles', () => {
  const photo = new File(['png'], 'photo.png', {type: 'image/png'});
  const data = (types: string[], text = '', files: File[] = [photo]) => ({
    files,
    types,
    getData: (format: string) => (format === 'text/plain' ? text : '')
  });

  it('takes the files a paste carries', () => {
    expect(pastedFiles(data(['Files']))).toEqual([photo]);
    expect(pastedFiles(data(['Files', 'text/plain'], '  \n'))).toEqual([photo]);
  });

  it('takes none when the paste has text, or no files', () => {
    expect(pastedFiles(data(['Files', 'text/plain'], 'Q3 numbers'))).toEqual([]);
    expect(pastedFiles(data(['text/plain'], 'Hello', []))).toEqual([]);
    expect(pastedFiles(null)).toEqual([]);
  });
});

describe('spokenContent', () => {
  it('says the text, then what the attachments come to, as the native thread does', () => {
    expect(spokenContent({text: 'Sounds good', attachmentSummary: '2 photos'})).toBe(
      'Sounds good. 2 photos'
    );
    expect(spokenContent({text: 'Look!', attachmentSummary: 'Photo'})).toBe('Look! Photo');
    expect(spokenContent({text: ' ', attachmentSummary: '3 attachments'})).toBe('3 attachments');
    expect(spokenContent({text: 'Lunch?'})).toBe('Lunch?');
  });
});

describe('the reader’s own deleted message', () => {
  it('says "You deleted this message"; a moderator’s removal says so whoever wrote it', () => {
    const deletedAt = at(8, 15, 0);
    expect(tombstoneText({deletedAt, removedByModerator: false, isOwn: true})).toBe(
      'You deleted this message'
    );
    expect(tombstoneText({deletedAt, removedByModerator: true, isOwn: true})).toBe(
      'Removed by a moderator'
    );
    expect(tombstoneText({deletedAt, removedByModerator: false, isOwn: false})).toBe(
      'This message was deleted'
    );
  });
});

describe('quotes', () => {
  it('say the quoted message’s text, then what its attachments come to', () => {
    expect(quoteContent({state: 'visible', authorName: 'Ben Carter', text: 'See you at 3'})).toBe(
      'See you at 3'
    );
    expect(
      quoteContent({state: 'visible', authorName: 'Ben', text: 'Plans', attachmentSummary: 'File'})
    ).toBe('Plans. File');
    expect(quoteContent({state: 'visible', authorName: 'Ben', attachmentSummary: '2 photos'})).toBe(
      '2 photos'
    );
  });

  it('say "Message deleted" for a deleted message and "Earlier message" from before the reader joined', () => {
    expect(quoteContent({state: 'deleted', targetId: 'm1', authorName: 'Ben Carter'})).toBe(
      'Message deleted'
    );
    expect(quoteContent({state: 'unavailable'})).toBe('Earlier message');
  });

  it('are named by who they quote and what it says', () => {
    expect(quoteLabel({state: 'visible', authorName: 'Ben Carter', text: 'See you at 3'})).toBe(
      'Replying to Ben Carter: See you at 3'
    );
    expect(quoteLabel({state: 'deleted', authorName: 'Ben Carter'})).toBe(
      'Replying to Ben Carter: Message deleted'
    );
    expect(quoteLabel({state: 'unavailable'})).toBe('Replying to an earlier message');
  });

  it('go into a message’s label after "edited"', () => {
    const reply = ada(at(8, 14, 5), {
      text: 'Sounds good',
      editedAt: at(8, 14, 7),
      quote: {state: 'visible', targetId: 'm0', authorName: 'Ben Carter', text: 'See you at 3'}
    });

    expect(messageLabel(reply)).toBe(
      'Ada Lovelace, 14:05, edited, replying to Ben Carter, “See you at 3”: Sounds good'
    );
    expect(messageLabel({...reply, quote: {state: 'unavailable'}})).toBe(
      'Ada Lovelace, 14:05, edited, replying to an earlier message: Sounds good'
    );
  });
});

describe('replyingToText', () => {
  it('names whose message is answered, or the reader’s own', () => {
    expect(replyingToText({authorName: 'Ada Lovelace', isOwn: false})).toBe(
      'Replying to Ada Lovelace'
    );
    expect(replyingToText({authorName: 'Maya Lindqvist', isOwn: true})).toBe(
      'Replying to yourself'
    );
  });
});

describe('reaction chips', () => {
  const summary = {
    counts: {like: 3, love: 0, celebrate: 1, thanks: 0, insightful: 0, funny: 2, sad: 0},
    total: 6,
    viewerReaction: 'like' as const
  };

  it('are the reactions used, in the reactions’ order, the reader’s own marked', () => {
    expect(reactionChips(summary)).toEqual([
      {type: 'like', emoji: '👍', label: 'Like', count: 3, isMine: true},
      {type: 'celebrate', emoji: '🎉', label: 'Celebrate', count: 1, isMine: false},
      {type: 'funny', emoji: '😄', label: 'Funny', count: 2, isMine: false}
    ]);
    expect(reactionChips(undefined)).toEqual([]);
    expect(reactionChips({...summary, counts: {...summary.counts, like: 0, celebrate: 0, funny: 0}, total: 0})).toEqual([]);
  });

  it('say the reaction, how many people, and whether the reader is one of them', () => {
    const [like, celebrate] = reactionChips(summary);
    expect(reactionChipLabel(like!)).toBe('Like, 3 people, including you');
    expect(reactionChipLabel(celebrate!)).toBe('Celebrate, 1 person');
    expect(reactionChipLabel({...like!, count: 1})).toBe('Like, you');
  });
});

describe('composer keys for replying and editing', () => {
  const press = (key: string, fields: Partial<Parameters<typeof composerKeyAction>[0]> = {}) => ({
    key,
    shiftKey: false,
    isComposing: false,
    ...fields
  });

  it('cancels with Escape', () => {
    expect(composerKeyAction(press('Escape'), false)).toBe('cancel');
    expect(composerKeyAction(press('Escape', {isComposing: true}), false)).toBeNull();
  });

  it('edits the reader’s last message with the Up arrow in an empty field', () => {
    expect(composerKeyAction(press('ArrowUp', {isEmpty: true}), false)).toBe('edit-last');
    expect(composerKeyAction(press('ArrowUp', {isEmpty: false}), false)).toBeNull();
    expect(composerKeyAction(press('ArrowUp', {isEmpty: true, shiftKey: true}), false)).toBeNull();
  });
});
