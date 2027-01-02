// The chat thread's and composer's decisions, as pure functions: how messages group, what the
// day separators, receipts and typing indicator say, what screen readers hear, and where the
// thread scrolls. The native chat blocks (packages/ui-native) follow the same behaviour spec.

import {
  type MessageActions,
  type PersonPhoto,
  type QuoteState,
  REACTION_EMOJI,
  REACTION_TYPES,
  type ReactionSummary,
  type ReactionType
} from '@beacon/core';
import {formatDate, plural} from '../../lib/format';
import {REACTION_LABELS} from '../../posts/engagement/reactions';

/** A chat message, as the thread shows it. Plain props: the thread knows nothing of the API. */
export interface ChatMessage {
  id: string;
  authorId: string;
  authorName: string;
  /** The author's photo, over their initials at the head of their messages. Initials without. */
  authorPhoto?: PersonPhoto | null;
  /**
   * Plain text of the message: for accessible names, announcements and previews. `''` for a
   * message that has only attachments.
   */
  text: string;
  /**
   * What its images and files come to in words, `@beacon/core`'s `attachmentSummary` ("Photo",
   * "2 files", "3 attachments"): said after its text, or instead of it. Left out when it has
   * none. The thread shows them through `renderAttachments`.
   */
  attachmentSummary?: string;
  /** When it was sent (ISO 8601). */
  sentAt: string;
  /** Sent by the signed-in person. */
  isOwn: boolean;
  /** Own messages only. */
  status?: ChatMessageStatus;
  /**
   * When it was deleted (ISO 8601): it stays in its place as a tombstone, with its author and time
   * but no text (see `tombstoneText`). Null or left out while it's there.
   */
  deletedAt?: string | null;
  /** A moderator removed it: its tombstone says "Removed by a moderator". */
  removedByModerator?: boolean;
  /** When its author last edited it (ISO 8601): it says "Edited". Null or left out otherwise. */
  editedAt?: string | null;
  /** The message it answers, quoted at the top of its bubble. Left out when it isn't a reply. */
  quote?: ChatQuote | null;
  /** Its reactions, as chips under its bubble. Left out or zero when it has none. */
  reactions?: ReactionSummary;
}

/**
 * The message a reply answers, as the reader may see it: `visible` (its author, text and what its
 * attachments come to), `deleted` (its author only: "Message deleted") or `unavailable`, from
 * before the reader joined, of which nothing is known ("Earlier message").
 */
export interface ChatQuote {
  state: QuoteState;
  /** The quoted message's id, to go to it. Left out when `unavailable`. */
  targetId?: string;
  /** Who wrote it ("You" for the reader): `visible` and `deleted` only. */
  authorName?: string;
  /** Its plain text, at most 140 characters (`visible` only); `''` or left out when it has none. */
  text?: string;
  /** What its attachments come to ("Photo", "2 attachments"); left out when it has none. */
  attachmentSummary?: string;
}

export type ChatMessageStatus = 'sending' | 'sent' | 'seen' | 'failed';

/**
 * What the reader may do with a message: `@beacon/core`'s `messageActions`, and whether they may
 * report it (Eltanin's `canReport`; "Report…" shows only with the thread's `onReport`).
 */
export type ChatMessageActions = MessageActions & {canReport?: boolean};

/** Consecutive messages by one person, shown under one header (initials, name and time). */
export interface ChatMessageGroup {
  /** The first message's id. */
  key: string;
  authorId: string;
  authorName: string;
  isOwn: boolean;
  /** When the first message was sent, for the header. */
  sentAt: string;
  messages: ChatMessage[];
  /** It starts at the first unread message: the "Unread messages" line goes before it. */
  startsUnread: boolean;
}

/** One local calendar day of a thread, under its day separator. */
export interface ChatDay {
  /** The first message's id. */
  key: string;
  /** When the day's first message was sent, for the separator. */
  sentAt: string;
  groups: ChatMessageGroup[];
}

/** Messages at most this far apart (inclusive) stay in one group. */
export const GROUP_WINDOW_SECONDS = 300;

const LOCALE = 'en-GB';
const time = new Intl.DateTimeFormat(LOCALE, {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
});
const weekday = new Intl.DateTimeFormat(LOCALE, {weekday: 'long'});

/** The local calendar day of `date`, as a whole number of days (daylight saving can't shift it). */
function localDayNumber(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
}

function sameLocalDay(a: string, b: string): boolean {
  return localDayNumber(new Date(a)) === localDayNumber(new Date(b));
}

function joinsGroup(previous: ChatMessage, next: ChatMessage): boolean {
  const gap = (Date.parse(next.sentAt) - Date.parse(previous.sentAt)) / 1000;
  return (
    previous.authorId === next.authorId &&
    sameLocalDay(previous.sentAt, next.sentAt) &&
    gap >= 0 &&
    gap <= GROUP_WINDOW_SECONDS
  );
}

/**
 * Groups `messages` (oldest first): consecutive messages join one group when they're by the same
 * person, on the same local day, and each comes at most five minutes after the one before it. The
 * first unread message (`firstUnreadId`) always starts a group of its own.
 */
export function groupMessages(
  messages: readonly ChatMessage[],
  firstUnreadId?: string
): ChatMessageGroup[] {
  const groups: ChatMessageGroup[] = [];
  let previous: ChatMessage | undefined;
  for (const message of messages) {
    const current = groups.at(-1);
    const startsUnread = message.id === firstUnreadId;
    if (current && previous && !startsUnread && joinsGroup(previous, message)) {
      current.messages.push(message);
    } else {
      groups.push({
        key: message.id,
        authorId: message.authorId,
        authorName: message.authorName,
        isOwn: message.isOwn,
        sentAt: message.sentAt,
        messages: [message],
        startsUnread
      });
    }
    previous = message;
  }
  return groups;
}

/** Whether, and how, a message was deleted, and (for the words) whether it was the reader's. */
export type ChatMessageDeletion = Pick<ChatMessage, 'deletedAt' | 'removedByModerator'> &
  Partial<Pick<ChatMessage, 'isOwn'>>;

/** What a moderator's removal leaves in the message's place. */
export const REMOVED_BY_MODERATOR_TEXT = 'Removed by a moderator';
/** What an author's own deletion leaves in the message's place (Bellatrix). */
export const DELETED_TEXT = 'This message was deleted';
/** What the reader's own deletion leaves in their message's place. */
export const OWN_DELETED_TEXT = 'You deleted this message';
/** The mark on a message its author edited. */
export const EDITED_TEXT = 'Edited';
/** A quote of a message that was deleted since. */
export const QUOTE_DELETED_TEXT = 'Message deleted';
/** A quote of a message from before the reader joined. */
export const QUOTE_UNAVAILABLE_TEXT = 'Earlier message';

/**
 * What a deleted message says in its place: "Removed by a moderator" when a moderator removed it,
 * otherwise "This message was deleted" (its author deleted it), or "You deleted this message" for
 * the reader's own. Null for a message that's there.
 */
export function tombstoneText(message: ChatMessageDeletion): string | null {
  if (message.removedByModerator) return REMOVED_BY_MODERATOR_TEXT;
  if (message.deletedAt) return message.isOwn ? OWN_DELETED_TEXT : DELETED_TEXT;
  return null;
}

/**
 * What a quote says under its author: the quoted text, then what its attachments come to ("Plans.
 * File"); "Message deleted"; or "Earlier message" for one from before the reader joined.
 */
export function quoteContent(quote: ChatQuote): string {
  if (quote.state === 'deleted') return QUOTE_DELETED_TEXT;
  if (quote.state === 'unavailable') return QUOTE_UNAVAILABLE_TEXT;
  return spokenContent({text: quote.text ?? '', attachmentSummary: quote.attachmentSummary});
}

/** A quote's accessible name: "Replying to Ben Carter: See you at 3". */
export function quoteLabel(quote: ChatQuote): string {
  if (quote.state === 'unavailable') return 'Replying to an earlier message';
  return `Replying to ${quote.authorName ?? ''}: ${quoteContent(quote)}`;
}

/** The composer's reply bar: "Replying to Ada Lovelace", or "Replying to yourself". */
export function replyingToText({authorName, isOwn}: {authorName: string; isOwn: boolean}): string {
  return isOwn ? 'Replying to yourself' : `Replying to ${authorName}`;
}

/** One reaction under a message, as its chip shows it. */
export interface ReactionChip {
  type: ReactionType;
  emoji: string;
  label: string;
  count: number;
  /** The reader's own reaction. */
  isMine: boolean;
}

/** The reactions a message has, in the reactions' order, leaving out those nobody used. */
export function reactionChips(summary: ReactionSummary | undefined): ReactionChip[] {
  if (!summary || summary.total === 0) return [];
  return REACTION_TYPES.filter(type => summary.counts[type] > 0).map(type => ({
    type,
    emoji: REACTION_EMOJI[type],
    label: REACTION_LABELS[type],
    count: summary.counts[type],
    isMine: summary.viewerReaction === type
  }));
}

/** A chip's accessible name: "Like, 3 people, including you", "Celebrate, 1 person", "Like, you". */
export function reactionChipLabel(chip: ReactionChip): string {
  if (chip.isMine && chip.count === 1) return `${chip.label}, you`;
  const people = plural(chip.count, 'person', 'people');
  return chip.isMine ? `${chip.label}, ${people}, including you` : `${chip.label}, ${people}`;
}

/** Whether `message` was deleted, and shows as a tombstone. */
export function isTombstone(message: ChatMessageDeletion): boolean {
  return tombstoneText(message) !== null;
}

/**
 * Where the "Unread messages" line goes: before the first message from someone else after
 * `lastReadMessageId`, passing over deleted ones (there's nothing left to read). Nothing when that
 * message isn't loaded (it may be older than what is, or deleted: a guess would draw the line in
 * the wrong place) or nobody else wrote after it.
 */
export function firstUnreadMessageId(
  messages: readonly ChatMessage[],
  lastReadMessageId: string | undefined
): string | undefined {
  if (lastReadMessageId === undefined) return undefined;
  const read = messages.findIndex(message => message.id === lastReadMessageId);
  if (read === -1) return undefined;
  return messages.slice(read + 1).find(message => !message.isOwn && !isTombstone(message))?.id;
}

/** The thread's groups (oldest first), split by local calendar day for the day separators. */
export function threadDays(messages: readonly ChatMessage[], firstUnreadId?: string): ChatDay[] {
  const days: ChatDay[] = [];
  for (const group of groupMessages(messages, firstUnreadId)) {
    const current = days.at(-1);
    if (current && sameLocalDay(current.sentAt, group.sentAt)) current.groups.push(group);
    else days.push({key: group.key, sentAt: group.sentAt, groups: [group]});
  }
  return days;
}

/**
 * A day separator's label, counted in local calendar days before `now`: "Today", "Yesterday",
 * the weekday ("Monday") from two to six days ago, then the date ("5 Jan 2027"). A day after
 * `now`'s (a clock running slow) counts as today.
 */
export function dayLabel(iso: string, now: number = Date.now()): string {
  const daysAgo = localDayNumber(new Date(now)) - localDayNumber(new Date(iso));
  if (daysAgo <= 0) return 'Today';
  if (daysAgo === 1) return 'Yesterday';
  if (daysAgo < 7) return weekday.format(new Date(iso));
  return formatDate(iso);
}

/** The local time a message was sent, on the 24-hour clock: "14:05". */
export function formatMessageTime(iso: string): string {
  return time.format(new Date(iso));
}

/**
 * Who is typing, from their names: "Ada Lovelace is typing…", "Ada Lovelace and Ben Carter are
 * typing…", then "Several people are typing…". Null when nobody is.
 */
export function typingText(names: readonly string[]): string | null {
  const [first, second] = names;
  if (first === undefined) return null;
  if (second === undefined) return `${first} is typing…`;
  if (names.length === 2) return `${first} and ${second} are typing…`;
  return 'Several people are typing…';
}

/** What shows under a message about its delivery. */
export interface ChatReceipt {
  label: string;
  /** Failed: it offers "Try again". */
  canRetry: boolean;
}

const RECEIPT_LABELS: Record<Exclude<ChatMessageStatus, 'failed'>, string> = {
  sending: 'Sending…',
  sent: 'Sent',
  seen: 'Seen'
};

/** The id of the reader's newest message in the thread, which carries the receipt. */
export function lastOwnMessageId(messages: readonly ChatMessage[]): string | null {
  return messages.findLast(message => message.isOwn)?.id ?? null;
}

/**
 * The receipt under `message`: "Sending…", "Sent" or "Seen" under the reader's newest message
 * only (`lastOwnId`), and "Not sent", with a retry, under any of theirs that failed. None under a
 * deleted message.
 */
export function receiptFor(message: ChatMessage, lastOwnId: string | null): ChatReceipt | null {
  if (!message.isOwn || !message.status || isTombstone(message)) return null;
  if (message.status === 'failed') return {label: 'Not sent', canRetry: true};
  if (message.id !== lastOwnId) return null;
  return {label: RECEIPT_LABELS[message.status], canRetry: false};
}

/** Whether the reader's own `message` failed to send. */
export function hasFailed(message: ChatMessage): boolean {
  return message.isOwn && message.status === 'failed';
}

/**
 * What a message says, for screen readers: its text, then what its attachments come to ("Sounds
 * good. 2 photos"), or those alone ("Photo"), as the native thread says it.
 */
export function spokenContent(message: Pick<ChatMessage, 'text' | 'attachmentSummary'>): string {
  const summary = message.attachmentSummary?.trim() ?? '';
  const text = message.text.trimEnd();
  if (summary === '') return message.text;
  if (text.trim() === '') return summary;
  return /[.!?…]$/u.test(text) ? `${text} ${summary}` : `${text}. ${summary}`;
}

/**
 * What's said of a message before its text: "Ada Lovelace, 14:05", then ", edited" and what it
 * replies to (", replying to Ben Carter, “See you at 3”") when it does. A tombstone says neither.
 */
export function messagePreamble(message: ChatMessage): string {
  const who = message.isOwn ? 'You' : message.authorName;
  let preamble = `${who}, ${formatMessageTime(message.sentAt)}`;
  if (isTombstone(message)) return preamble;
  if (message.editedAt) preamble += ', edited';
  const {quote} = message;
  if (quote?.state === 'unavailable') preamble += ', replying to an earlier message';
  else if (quote) preamble += `, replying to ${quote.authorName ?? ''}, “${quoteContent(quote)}”`;
  return preamble;
}

/**
 * What a screen reader says for a message: "Ada Lovelace, 14:05: Lunch?", or for the reader's
 * own "You, 14:05: Yes", with ", Not sent" when it failed. Its attachments come after its text:
 * "Ada Lovelace, 14:05: Sounds good. 2 photos"; an edit and a quote before it (see
 * `messagePreamble`). A deleted one says what its tombstone does: "Ada Lovelace, 14:05: Removed by
 * a moderator".
 */
export function messageLabel(message: ChatMessage): string {
  const text = tombstoneText(message) ?? spokenContent(message);
  const label = `${messagePreamble(message)}: ${text}`;
  return hasFailed(message) ? `${label}, Not sent` : label;
}

/** How the thread's messages changed between two renders. */
export interface MessagesChange {
  /** After the last message it already had, oldest first. */
  appended: ChatMessage[];
  /** Older messages arrived before the first one it had. */
  prepended: boolean;
  /** None of the messages it had are left: another conversation, or a fresh load. */
  replaced: boolean;
}

/** Compares the thread's messages before and after an update, by id. */
export function messagesChange(
  previous: readonly ChatMessage[],
  next: readonly ChatMessage[]
): MessagesChange {
  const known = new Set(previous.map(message => message.id));
  const firstKnown = next.findIndex(message => known.has(message.id));
  if (firstKnown === -1) {
    return previous.length === 0
      ? {appended: [...next], prepended: false, replaced: false}
      : {appended: [], prepended: false, replaced: true};
  }
  const lastKnown = next.findLastIndex(message => known.has(message.id));
  return {appended: next.slice(lastKnown + 1), prepended: firstKnown > 0, replaced: false};
}

/** Announcements of a message quote at most this many characters of it. */
const ANNOUNCED_CHARACTERS = 100;

/** `text` on one line, cut to about 100 characters with "…" after it. */
export function shortenForAnnouncement(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  // By code point, so an emoji is never cut in half.
  const characters = Array.from(line);
  if (characters.length <= ANNOUNCED_CHARACTERS) return line;
  return `${characters.slice(0, ANNOUNCED_CHARACTERS).join('').trimEnd()}…`;
}

/**
 * What to tell screen readers about `change`: the newest appended message from someone else,
 * "Ada Lovelace: Lunch?", its attachments after its text ("Ada Lovelace: Photo"). Nothing for the
 * reader's own messages, deleted ones, or older ones loaded at the top.
 */
export function announcementFor(change: MessagesChange): string | null {
  const message = change.appended.findLast(appended => !appended.isOwn && !isTombstone(appended));
  return message
    ? `${message.authorName}: ${shortenForAnnouncement(spokenContent(message))}`
    : null;
}

/** Where the thread's scroll area is, as the DOM reports it. */
export interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/** The reader counts as at the bottom within this many pixels of it. */
const BOTTOM_SLACK_PX = 32;
/** Older messages are asked for within this many pixels of the top. */
const LOAD_OLDER_PX = 200;

/** Whether the reader is at (or within a few pixels of) the latest message. */
export function isNearBottom({scrollTop, scrollHeight, clientHeight}: ScrollMetrics): boolean {
  return scrollHeight - scrollTop - clientHeight <= BOTTOM_SLACK_PX;
}

/** Whether the reader is near enough the top to load older messages. */
export function shouldLoadOlder({scrollTop}: ScrollMetrics): boolean {
  return scrollTop <= LOAD_OLDER_PX;
}

/** The scroll position that keeps what the reader sees in place after content grew above it. */
export function keepPlaceScrollTop(
  before: Pick<ScrollMetrics, 'scrollTop' | 'scrollHeight'>,
  scrollHeight: number
): number {
  return before.scrollTop + (scrollHeight - before.scrollHeight);
}

/** The unread line sits this far below the top of the view when the thread opens at it. */
const UNREAD_LINE_OFFSET_PX = 12;

/**
 * Where the thread opens when it has an unread line `lineTop` pixels down its content: the line
 * just below the top of the view, so the reader starts at what they haven't read; or the latest
 * message, when everything from the line down fits in the view.
 */
export function openingScrollTop(
  lineTop: number,
  {scrollHeight, clientHeight}: Pick<ScrollMetrics, 'scrollHeight' | 'clientHeight'>
): number {
  const bottom = Math.max(0, scrollHeight - clientHeight);
  return Math.max(0, Math.min(lineTop - UNREAD_LINE_OFFSET_PX, bottom));
}

export interface ScrollDecision {
  scroll: 'to-bottom' | 'keep-place' | 'stay';
  /** Messages from others arrived out of view: offer "New messages". */
  newMessagesBelow: boolean;
}

/**
 * Where the thread scrolls after its messages change (`change` is null on the first render). It
 * starts at the bottom, goes there when the reader sends a message, and stays pinned there while
 * the reader is there. Older messages arriving at the top keep the reader's place. Otherwise it
 * stays put, and offers "New messages" when others' arrive out of view.
 */
export function scrollDecision(
  change: MessagesChange | null,
  wasAtBottom: boolean
): ScrollDecision {
  if (change === null || change.replaced) return {scroll: 'to-bottom', newMessagesBelow: false};
  const {appended, prepended} = change;
  if (appended.some(message => message.isOwn)) {
    return {scroll: 'to-bottom', newMessagesBelow: false};
  }
  if (prepended) return {scroll: 'keep-place', newMessagesBelow: appended.length > 0};
  if (wasAtBottom) return {scroll: 'to-bottom', newMessagesBelow: false};
  return {scroll: 'stay', newMessagesBelow: appended.length > 0};
}

/** A key press in the composer, as far as sending goes. */
export interface ComposerKey {
  key: string;
  shiftKey: boolean;
  /** An input method (e.g. for Japanese) is composing: Enter confirms its word. */
  isComposing: boolean;
  /** The field is empty (and nothing is attached). */
  isEmpty?: boolean;
}

/**
 * What a key press in the composer does beyond typing: Enter sends (or saves an edit), Shift+Enter
 * adds a line; on a touch screen (`isCoarsePointer`) Enter adds a line too, and only the button
 * sends. Escape cancels a reply or an edit, and the Up arrow in an empty field edits the reader's
 * last message.
 */
export function composerKeyAction(
  press: ComposerKey,
  isCoarsePointer: boolean
): 'send' | 'cancel' | 'edit-last' | null {
  if (press.isComposing) return null;
  if (press.key === 'Escape') return 'cancel';
  if (press.key === 'ArrowUp') return press.isEmpty && !press.shiftKey ? 'edit-last' : null;
  if (press.key !== 'Enter' || press.shiftKey || isCoarsePointer) return null;
  return 'send';
}

/** What a paste into the composer carries, as the browser's clipboard data has it. */
export interface PastedData {
  files?: ArrayLike<File> | null;
  types?: ArrayLike<string> | null;
  getData: (format: string) => string;
}

/**
 * The files a paste carries (a screenshot, an image copied from a page), to attach; none when the
 * clipboard has text too, as posts' composer decides: office apps copy a picture of the text
 * along with it, and the text is what was meant.
 */
export function pastedFiles(data: PastedData | null): File[] {
  const files = Array.from(data?.files ?? []);
  if (!data || files.length === 0) return [];
  const hasText = Array.from(data.types ?? []).includes('text/plain');
  return hasText && data.getData('text/plain').trim() !== '' ? [] : files;
}

/** Typing is signalled at most this often. */
export const TYPING_SIGNAL_MS = 3000;

/** Whether an edit at `now` should signal typing, given when it was last signalled. */
export function shouldSignalTyping(lastSignalledAt: number | null, now: number): boolean {
  return lastSignalledAt === null || now - lastSignalledAt >= TYPING_SIGNAL_MS;
}

/** "N characters left" in the last tenth of `maxLength`; null before then, or without a limit. */
export function charactersLeftText(length: number, maxLength: number | undefined): string | null {
  if (maxLength === undefined) return null;
  const left = Math.max(0, maxLength - length);
  if (left > maxLength / 10) return null;
  return plural(left, 'character left', 'characters left');
}
